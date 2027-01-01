import type { Express,RequestHandler } from 'express';

type Method = 'get'|'post'|'patch'|'put';
type Path = string | string[];
type Credential = 'public'|'agent-token'|'signed-stock'|'signed-payment'|'signed-refund'|'signed-return-media';
type Access = readonly string[] | Credential;
const declared = new WeakMap<RequestHandler,Access>();

export function declareAccess<H extends RequestHandler>(access: Access, handler: H): H {
  declared.set(handler,access);
  return handler;
}

export function boundary(credential: Credential) {
  return declareAccess(credential,(_req,_res,next)=>next());
}

export function checkedRoutes(app: Express) {
  const manifest:{method:string;path:string;access:Access}[]=[];
  function add(method: Method,path: Path,handlers: RequestHandler[]) {
    const access=declared.get(handlers[0]);
    if (!access || (Array.isArray(access) && !access.length)) {
      throw new Error('Route has no access declaration: '+method.toUpperCase()+' '+path);
    }
    app[method](path,...handlers);
    for (const entry of typeof path==='string'?[path]:path) manifest.push({method:method.toUpperCase(),path:entry,access});
  }
  return {
    get:(path:Path,...handlers:RequestHandler[])=>add('get',path,handlers),
    post:(path:Path,...handlers:RequestHandler[])=>add('post',path,handlers),
    patch:(path:Path,...handlers:RequestHandler[])=>add('patch',path,handlers),
    put:(path:Path,...handlers:RequestHandler[])=>add('put',path,handlers),
    manifest,
  };
}

export type Routes = ReturnType<typeof checkedRoutes>;
