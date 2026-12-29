
const pg = require('pg');
const original = pg.Client.prototype.query;
const spans = new Map();
pg.Client.prototype.query = function(query,...args) {
  const sql = typeof query === 'string' ? query.trim() : '';
  const action = [
    [/^INSERT INTO (product|variant|offer)\b/,'insert'],
    [/^UPDATE offer SET missing_runs/,'missing'],
    [/^INSERT INTO feed_run/,'save'],
    [/^SELECT sku,price_paise/,'lock offers'],
  ].find(([pattern])=>pattern.test(sql));
  if (!action) return original.call(this,query,...args);
  const key = action[1] === 'insert' ? sql.split(/\s+/)[2].split('(')[0] : action[1];
  const summary = spans.get(key) ?? {count:0,ms:0,first:[],last:[],max:0};
  spans.set(key,summary);
  summary.count++;
  const start = performance.now();
  return original.call(this,query,...args).then(async result => {
    const ms = performance.now()-start;
    summary.ms += ms;
    summary.max = Math.max(summary.max,ms);
    if (summary.first.length < 3) summary.first.push(Math.round(ms));
    summary.last.push(Math.round(ms));
    if (summary.last.length > 3) summary.last.shift();
    if (process.env.FEED_PROFILE_EXPLAIN && ((key==='offer' && summary.count===18) || (key==='missing' && summary.count===2))) {
      const plan = await original.call(this,'EXPLAIN (COSTS TRUE) ' + query,...args);
      console.error(key + ' query plan:\n'+ plan.rows.map(row=>row['QUERY PLAN'].replace(/ANY \('\{.*?\}'::text\[\]\)/g,'ANY (array of 30,000 SKUs)')).join('\n'));
    }
    return result;
  });
};
process.on('exit',()=>console.error('Query profile (ms)',JSON.stringify(Object.fromEntries(spans))));
