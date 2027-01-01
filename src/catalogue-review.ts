import type { Routes } from './route-access.js';
import { csvCells } from './feed-format.js';

import express from 'express';
import { photoType } from './return-media.js';
import type { Pool } from 'pg';
import { z } from 'zod';
import { CommerceError } from './catalogue.js';
import type { Tenant } from './database.js';
import type { Clock } from './clock.js';
import { fulfilmentInput,fulfilmentResult,type OrderAccess,type OrderActor } from './fulfilment.js';
import { setOperator } from './merchant-onboarding.js';

const merchantRoles=['merchant_owner','catalogue_manager'];
const note=z.string().trim().min(1).max(2000);
export function registerCatalogueReview(app:Routes,pool:Pool,tenant:Tenant,allow:OrderAccess,now:Clock) {
  const merchant=allow(...merchantRoles),operator=allow('operator');
  const base='/api/v1/merchant/catalogue';
  app.get(base,merchant,async (_req,res)=>{
    const user:OrderActor=res.locals.user;
    res.json(await tenant(user.organization_id,async c=>(await c.query(`
      SELECT o.id,o.sku,p.title,p.category,v.label AS variant,v.power_w,v.power_confirmed,
        o.price_paise,o.stock,o.delivery_paise,o.delivery_days,o.return_policy,o.catalogue_product_id,o.catalogue_held,
        latest.decision,latest.points,latest.facts,
        CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('id',s.id,'power_w',s.power_w,'evidence',s.evidence,'state',s.state) END AS suggestion
      FROM offer o JOIN variant v ON (v.organization_id,v.id)=(o.organization_id,o.variant_id)
      JOIN product p ON (p.organization_id,p.id)=(v.organization_id,v.product_id)
      LEFT JOIN LATERAL (SELECT decision,points,facts FROM catalogue_match WHERE offer_id=o.id ORDER BY revision DESC LIMIT 1) latest ON true
      LEFT JOIN catalogue_suggestion s ON (s.organization_id,s.offer_id)=(o.organization_id,o.id) AND s.state='suggested'
      WHERE o.organization_id=$1 ORDER BY o.catalogue_held DESC,o.sku LIMIT 200`,[user.organization_id])).rows));
  });
  app.get('/api/v1/merchant/catalogue.csv',merchant,async (_req,res)=>{
    const user:OrderActor=res.locals.user;
    const headers=['sku','title','category','variant','price','stock','pin_codes','updated_at','power_w','delivery_paise',
      'delivery_days','return_policy','brand','model','gtin','country_of_origin'];
    const {rows}=await tenant(user.organization_id,c=>c.query(`SELECT o.sku,p.title,p.category,v.label AS variant,
      round(o.price_paise::numeric/100,2) AS price,o.stock,o.pin_min||'-'||o.pin_max AS pin_codes,o.stock_as_of AS updated_at,
      CASE WHEN v.power_confirmed THEN v.power_w END AS power_w,o.delivery_paise,o.delivery_days,o.return_policy,
      latest.facts->>'brand' AS brand,latest.facts->>'model' AS model,latest.facts->>'gtin' AS gtin,
      latest.facts->>'country_of_origin' AS country_of_origin
      FROM offer o JOIN variant v ON (v.organization_id,v.id)=(o.organization_id,o.variant_id)
      JOIN product p ON (p.organization_id,p.id)=(v.organization_id,v.product_id)
      LEFT JOIN LATERAL (SELECT facts FROM catalogue_match WHERE offer_id=o.id ORDER BY revision DESC LIMIT 1) latest ON true
      WHERE o.organization_id=$1 ORDER BY o.sku LIMIT 50000`,[user.organization_id]));
    const lines=rows.map(row=>csvCells(headers.map(field=>{
      const value=row[field];
      return value instanceof Date ? value.toISOString() : String(value ?? '');
    })));
    res.set('Cache-Control','no-store').attachment('catalogue.csv').type('text/csv').send([csvCells(headers),...lines].join('\r\n'));
  });
  app.get('/api/v1/merchant/orders.csv',merchant,async (_req,res)=>{
    const user:OrderActor=res.locals.user;
    const headers=['id','title','quantity','total_paise','arrival_date','status'];
    const {rows}=await tenant(user.organization_id,c=>c.query(`SELECT id,title,quantity,total_paise,arrival_date::text,status
      FROM customer_order WHERE seller_organization_id=$1 ORDER BY created_at DESC,id LIMIT 50000`,[user.organization_id]));
    const lines=rows.map(row=>csvCells(headers.map(field=>String(row[field]))));
    res.set('Cache-Control','no-store').attachment('orders.csv').type('text/csv').send([csvCells(headers),...lines].join('\r\n'));
  });
  app.post(base+'/:id/terms',merchant,async (req,res)=>{
    const user:OrderActor=res.locals.user,id=fulfilmentInput(z.uuid(),req.params.id);
    const terms=fulfilmentInput(z.object({price_paise:z.number().int().min(1).max(10000000),
      delivery_paise:z.number().int().min(0).max(1000000),delivery_days:z.number().int().min(0).max(30),
      return_policy:z.string().trim().min(1).max(500)}).strict(),req.body);
    await tenant(user.organization_id,async c=>{
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[user.organization_id]);
      const {rows:[item]}=await c.query('SELECT mrp_paise FROM offer WHERE id=$1 AND organization_id=$2 FOR UPDATE',[id,user.organization_id]);
      if (!item) throw new CommerceError(404,'NOT_FOUND','Offer not found.');
      if (item.mrp_paise!==null && terms.price_paise>item.mrp_paise) throw new CommerceError(422,'PRICE_ABOVE_MRP','Price exceeds MRP.');
      await c.query(`UPDATE offer SET price_paise=$2,delivery_paise=$3,delivery_days=$4,return_policy=$5,updated_at=$6 WHERE id=$1`,
        [id,terms.price_paise,terms.delivery_paise,terms.delivery_days,terms.return_policy,now()]);
      await c.query('INSERT INTO audit_event(organization_id,actor_id,action,request_id) VALUES($1,$2,$3,$4)',
        [user.organization_id,user.user_id,'catalogue.offer.edit',res.locals.rid]);
    });
    res.status(204).end();
  });
  app.post(base+'/:id/confirm-power',merchant,async (req,res)=>{
    const user:OrderActor=res.locals.user,id=fulfilmentInput(z.uuid(),req.params.id);
    const {power_w}=fulfilmentInput(z.object({power_w:z.number().int().min(1).max(10000)}).strict(),req.body);
    const result=await tenant(user.organization_id,c=>c.query(`UPDATE variant v SET power_w=$3,power_confirmed=true
      FROM offer o WHERE o.id=$1 AND o.organization_id=$2 AND (v.organization_id,v.id)=(o.organization_id,o.variant_id)`,
    [id,user.organization_id,power_w]));
    if (!result.rowCount) throw new CommerceError(404,'NOT_FOUND','Offer not found.');
    res.status(204).end();
  });
  app.post(base+'/:id/corrections',merchant,async (req,res)=>{
    const user:OrderActor=res.locals.user,id=fulfilmentInput(z.uuid(),req.params.id);
    const form=fulfilmentInput(z.object({title:z.string().trim().min(10).max(150),explanation:note}).strict(),req.body);
    const {rows:[item]}=await tenant(user.organization_id,c=>c.query(`
      INSERT INTO catalogue_correction(organization_id,offer_id,product_id,proposed_title,explanation,created_at)
        SELECT organization_id,id,catalogue_product_id,$3,$4,$5 FROM offer
        WHERE id=$1 AND organization_id=$2 AND catalogue_product_id IS NOT NULL RETURNING id`,
    [id,user.organization_id,form.title,form.explanation,now()]));
    if (!item) throw new CommerceError(404,'NOT_FOUND','Shared product not found.');
    res.status(201).json(item);
  });

  app.post(base+'/:id/images',merchant,express.raw({type:()=>true,limit:'2mb',inflate:false}),async (req,res)=>{
    const user:OrderActor=res.locals.user,id=fulfilmentInput(z.uuid(),req.params.id);
    const image=photoType(req.body);
    if (!image || image.width<800 || image.height<800) throw new CommerceError(422,'INVALID_IMAGE','Use a JPG or PNG at least 800 px on each side.');
    const {rows:[{code,image_id}]}=await tenant(user.organization_id,c=>c.query(
      'SELECT * FROM upload_catalogue_image($1,$2,$3,$4,$5)',[id,image.mime,image.width,image.height,req.body]));
    if (code==='IMAGE_LIMIT') throw new CommerceError(409,code,'Each product supports up to eight images.');
    fulfilmentResult(code);
    res.status(201).json({id:image_id});
  });

  app.get(['/api/v1/operator/catalogue','/api/v1/ops/catalogue','/ops/catalogue'],operator,async (_req,res)=>{
    const user:OrderActor=res.locals.user;
    res.json(await tenant(user.organization_id,async c=>{
      await setOperator(c,user);
      const {rows:matches}=await c.query(`SELECT m.id,m.points,m.facts,m.note,m.decision,o.sku,
        p.title AS candidate_title,p.brand AS candidate_brand,p.model AS candidate_model,p.power_w AS candidate_power
        FROM catalogue_match m JOIN offer o ON o.id=m.offer_id LEFT JOIN catalogue_product p ON p.id=m.candidate_id
        WHERE m.decision IN ('review','joined') AND m.revision=(SELECT max(next.revision) FROM catalogue_match next WHERE next.offer_id=m.offer_id)
        ORDER BY (m.decision='review') DESC,m.revision DESC LIMIT 100`);
      const {rows:corrections}=await c.query(`SELECT c.id,c.explanation,c.proposed_title,p.title AS current_title
        FROM catalogue_correction c JOIN catalogue_product p ON p.id=c.product_id WHERE c.state='review'
        ORDER BY c.created_at,c.id LIMIT 100`);
      const {rows:images}=await c.query(`SELECT r.id,r.reason,i.product_id,i.width,i.height FROM catalogue_image_report r
        JOIN catalogue_image i ON i.id=r.image_id WHERE r.decision IS NULL ORDER BY r.created_at,r.id LIMIT 100`);
      return {matches,corrections,images};
    }));
  });
  app.get(['/api/v1/operator/catalogue/images/:id','/api/v1/ops/catalogue/images/:id','/ops/catalogue/images/:id'],operator,async (req,res)=>{
    const user:OrderActor=res.locals.user,id=fulfilmentInput(z.uuid(),req.params.id);
    const {rows:[image]}=await tenant(user.organization_id,async c=>{
      await setOperator(c,user);
      return c.query('SELECT * FROM read_reported_catalogue_image($1)',[id]);
    });
    if (!image) throw new CommerceError(404,'NOT_FOUND','Image report not found.');
    res.set({'Cache-Control':'private, no-store','Content-Security-Policy':"default-src 'none'; sandbox"})
      .type(image.content_type).send(image.content);
  });

  for (const [path,actions,sql] of [
    ['matches',['join','separate'],'SELECT resolve_catalogue_match($1,$2,$3) AS code'],
    ['corrections',['approve','reject'],'SELECT resolve_catalogue_correction($1,$2,$3) AS code'],
    ['images',['restore','remove'],'SELECT resolve_catalogue_image($1,$2,$3) AS code'],
  ] as const) {
    const suffix='/catalogue/'+path+'/:id';
    app.post(['/api/v1/operator'+suffix,'/api/v1/ops'+suffix,'/ops'+suffix],operator,async (req,res)=>{
      const user:OrderActor=res.locals.user,id=fulfilmentInput(z.uuid(),req.params.id);
      const form=fulfilmentInput(z.object({action:z.enum(actions),note}).strict(),req.body);
      const {rows:[{code}]}=await tenant(user.organization_id,async c=>{
        await setOperator(c,user);
        return c.query(sql,[id,form.action,form.note]);
      });
      fulfilmentResult(code);
      res.status(204).end();
    });
  }

  app.get('/api/v1/products/:id',allow('consumer'),async (req,res)=>{
    const id=fulfilmentInput(z.uuid(),req.params.id);
    const {rows:offers}=await pool.query(`SELECT id AS offer_id,title,merchant,label,price_paise,delivery_paise,
      free_delivery_from_paise,power_w,power_confirmed FROM searchable_catalogue(NULL,$2)
      WHERE catalogue_product_id=$1 ORDER BY price_paise,id LIMIT 100`,[id,now()]);
    if (!offers.length) throw new CommerceError(404,'NOT_FOUND','No available offers for this product.');
    const {rows:images}=await pool.query('SELECT * FROM visible_catalogue_images($1)',[id]);
    res.json({id,title:offers[0].title,offers,images});
  });
  const imagePath='/api/v1/products/:id/images/:imageId';
  app.get(imagePath,allow('consumer'),async (req,res)=>{
    const ids=fulfilmentInput(z.object({id:z.uuid(),imageId:z.uuid()}),req.params);
    const {rows:[image]}=await pool.query('SELECT * FROM read_catalogue_image($1,$2)',[ids.imageId,ids.id]);
    if (!image) throw new CommerceError(404,'NOT_FOUND','Product image not found.');
    res.set({'Cache-Control':'private, no-store','Content-Security-Policy':"default-src 'none'; sandbox"})
      .type(image.content_type).send(image.content);
  });
  app.post(imagePath+'/report',allow('consumer'),async (req,res)=>{
    const user:OrderActor=res.locals.user;
    const ids=fulfilmentInput(z.object({id:z.uuid(),imageId:z.uuid()}),req.params);
    const form=fulfilmentInput(z.object({reason:note}).strict(),req.body);
    const {rows:[{reported}]}=await tenant(user.organization_id,c=>c.query(
      'SELECT report_catalogue_image($1,$2,$3,$4) AS reported',[ids.imageId,ids.id,user.user_id,form.reason]));
    if (!reported) throw new CommerceError(404,'NOT_FOUND','Product image not found.');
    res.status(204).end();
  });
}
