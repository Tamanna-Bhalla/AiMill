import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const git = (args, input, encoding='utf8') => execFileSync('git', ['-c','core.fsmonitor=false',...args],
  {input,encoding,maxBuffer:64*1024*1024});
const limit=2*1024*1024;
const rules=[
  ['private key',/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/],
  ['AWS access key',/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['GitHub token',/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/],
  ['Slack token',/\bxox[baprs]-[A-Za-z0-9-]{15,}\b/],
  ['API key',/\bsk-(?:proj-|live-|test-|ant-)?[A-Za-z0-9_-]{30,}\b/],
  ['database URL with literal password',/\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s:@$<>'"`]+:(?!change_me@|password@|example@)[^\s@$<>'"`]+@[^\s<>'"`]+/i],
];
function inspect(source,label,findings) {
  if (source.includes('\0')) return;
  for (const [rule,pattern] of rules) if (pattern.test(source)) findings.add(label+' · '+rule);
}
const environmentFile=(file)=>/(?:^|\/)\.env(?:\.[^/]+)?$/.test(file) && !file.endsWith('.example');

const reports=new Set(), files=new Set(git(['ls-files','-c','-o','--exclude-standard','-z']).split('\0').filter(Boolean));
let skippedFiles=0;
for (const file of files) {
  let metadata;
  try { metadata=statSync(file,{throwIfNoEntry:false}); } catch { continue; }
  if (!metadata?.isFile()) continue;
  if (metadata.size>limit) { skippedFiles++; continue; }
  inspect(readFileSync(file,'utf8'),'worktree '+file,reports);
  if (environmentFile(file)) {
    reports.add('worktree '+file+' · tracked or unignored environment file');
  }
}

const objects=new Map();
for (const line of git(['rev-list','--objects','--all']).trim().split('\n')) {
  const [id,...path]=line.split(' ');
  if (id) objects.set(id,path.join(' '));
}
const sizes=git(['cat-file','--batch-check'],[...objects.keys()].join('\n')+'\n').trim().split('\n');
const blobs=[];
let skippedBlobs=0;
for (const line of sizes) {
  const [id,type,size]=line.split(' ');
  if (type!=='blob') continue;
  if (Number(size)>limit) { skippedBlobs++; continue; }
  blobs.push({id,size:Number(size)});
}
for (let first=0;first<blobs.length;first+=16) {
  const batch=blobs.slice(first,first+16);
  const payload=git(['cat-file','--batch'],batch.map(({id})=>id).join('\n')+'\n',null);
  let cursor=0;
  for (const {id,size} of batch) {
    const headerEnd=payload.indexOf(10,cursor);
    if (payload.toString('ascii',cursor,headerEnd)!==`${id} blob ${size}`) throw new Error('Unexpected Git blob response');
    const file=objects.get(id);
    const label='history '+id.slice(0,12)+' '+file;
    inspect(payload.toString('utf8',headerEnd+1,headerEnd+1+size),label,reports);
    if (environmentFile(file)) reports.add(label+' · historical environment file');
    cursor=headerEnd+size+2;
  }
}
inspect(git(['log','--all','--format=%B']),'commit messages',reports);
console.log(`Scanned ${files.size} tracked or unignored paths and ${blobs.length} reachable blobs. Skipped ${skippedFiles} worktree files and ${skippedBlobs} historical blobs over 2 MiB.`);
for (const finding of reports) console.log(finding);
console.log(`${reports.size} findings. Matched values are omitted.`);
process.exitCode=reports.size ? 1 : 0;
