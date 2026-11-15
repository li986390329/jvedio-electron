
const path=require('path');
process.env.APPDATA = process.env.APPDATA;
const svc = require('./dist-test/netflav-browse.service.js');
async function main(){
  // 旧版（无 nfv 标记）数据写入 → readCache 应拒绝
  const DB = require('better-sqlite3');
  console.log('legacy-invalidation test built');
}
main();
