import { boundary,checkedRoutes } from './route-access.js';

import { createHmac,randomBytes,timingSafeEqual } from 'node:crypto';
import express from 'express';
import type { Pool } from 'pg';
import type { Clock } from './clock.js';

const maxDimension = 8192;
const pngHeader = Buffer.from('89504e470d0a1a0a','hex');

function png(buffer: Buffer) {
  if (!buffer.subarray(0,8).equals(pngHeader)) return false;
  let hasPixels = false;
  let dimensions: {width:number;height:number}|undefined;
  let offset = 8;
  while (offset+12<=buffer.length) {
    const length=buffer.readUInt32BE(offset);
    const end=offset+12+length;
    if (end>buffer.length) return false;
    const type=buffer.toString('ascii',offset+4,offset+8);
    if (offset===8) {
      if (type!=='IHDR' || length!==13) return false;
      const width=buffer.readUInt32BE(offset+8),height=buffer.readUInt32BE(offset+12);
      if (!width || !height || width>maxDimension || height>maxDimension) return false;
      dimensions={width,height};
    }
    if (type==='IDAT' && length>0) hasPixels=true;
    if (type==='IEND') return hasPixels && length===0 && end===buffer.length ? dimensions : false;
    offset=end;
  }
  return false;
}

function jpeg(buffer: Buffer) {
  if (buffer.length<12 || buffer.readUInt16BE(0)!==0xffd8 || buffer.readUInt16BE(buffer.length-2)!==0xffd9) return false;
  let dimensions: {width:number;height:number}|undefined;
  let offset=2;
  while (offset+4<buffer.length) {
    if (buffer[offset]!==0xff) return false;
    while (buffer[offset]===0xff) offset++;
    const marker=buffer[offset++];
    if (offset+2>=buffer.length) return false;
    const length=buffer.readUInt16BE(offset);
    if (length<2 || offset+length>buffer.length-2) return false;
    if (marker===0xda) return length>=6 && offset+length<buffer.length-2 ? dimensions : false;
    if ([0xc0,0xc1,0xc2].includes(marker)) {
      if (length<8) return false;
      const height=buffer.readUInt16BE(offset+3),width=buffer.readUInt16BE(offset+5);
      if (width>0 && height>0 && width<=maxDimension && height<=maxDimension) dimensions={width,height};
    }
    offset+=length;
  }
  return false;
}

export function photoType(buffer: unknown) {
  if (!Buffer.isBuffer(buffer)) return null;
  const pngSize=png(buffer);
  if (pngSize) return { mime:'image/png',extension:'png',...pngSize };
  const jpegSize=jpeg(buffer);
  if (jpegSize) return { mime:'image/jpeg',extension:'jpg',...jpegSize };
  return null;
}

export type ReturnPhotoLink = (id: string) => string;

export function returnMedia(pool: Pool,clock: Clock,origin: string,secret = randomBytes(32)) {
  const app=express();
  const base=new URL(origin);
  const sign=(id:string,until:number) => createHmac('sha256',secret).update(id+':'+until).digest();
  const link: ReturnPhotoLink = id => {
    const until=clock().getTime()+300_000;
    const url=new URL('/return-photos/'+id,base);
    url.searchParams.set('until',String(until));
    url.searchParams.set('token',sign(id,until).toString('hex'));
    return String(url);
  };
  const routes=checkedRoutes(app);
  app.locals.routeAccess=routes.manifest;
  routes.get('/return-photos/:id',boundary('signed-return-media'),async (req,res) => {
    const id=req.params.id,until=Number(req.query.until);
    const token=String(req.query.token ?? '');
    if (typeof id!=='string' || !/^[0-9a-f-]{36}$/i.test(id) || !Number.isSafeInteger(until) || until<=clock().getTime() ||
        !/^[0-9a-f]{64}$/.test(token) || !timingSafeEqual(sign(id,until),Buffer.from(token,'hex'))) {
      res.sendStatus(404); return;
    }
    const { rows:[photo] } = await pool.query('SELECT * FROM read_return_photo($1)',[id]);
    if (!photo) { res.sendStatus(404); return; }
    res.set({'Cache-Control':'private, no-store','Content-Security-Policy':"default-src 'none'; sandbox",
      'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'})
      .attachment(photo.name).type(photo.content_type).send(photo.content);
  });
  return {app,link};
}
