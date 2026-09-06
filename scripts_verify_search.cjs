const Database = require('better-sqlite3');
const db = new Database(':memory:');

db.exec(`
  CREATE TABLE metadata (DataID INTEGER PRIMARY KEY, DBId INTEGER, DataType INTEGER, Path TEXT, Title TEXT);
  CREATE TABLE metadata_video (DataID INTEGER PRIMARY KEY, VID TEXT);
`);
db.prepare("INSERT INTO metadata VALUES (10,1,0,'/p/IPX-001.mp4','My Movie'), (11,1,0,'/p/abc-002.MP4','Other Film'), (12,1,0,'','Hidden')").run();
db.prepare("INSERT INTO metadata_video VALUES (10,'IPX-001'), (11,'ABC-002'), (12,'HID-003')").run();

function runVideo(kw, dbId) {
  const rows = db.prepare(`
    SELECT m.Title, v.VID FROM metadata m
    LEFT JOIN metadata_video v ON v.DataID=m.DataID
    WHERE m.DBId=@dbId AND m.DataType=@dt
      AND (LOWER(m.Title) LIKE LOWER(@kw) OR LOWER(v.VID) LIKE LOWER(@kw) OR LOWER(m.Path) LIKE LOWER(@kw))`)
    .all({ dbId, dt: 0, kw: `%${kw.toLowerCase()}%` });
  return rows;
}

console.log('video kw="ipx"   (小写番号查):', JSON.stringify(runVideo('ipx', 1).map(r=>r.VID)));
console.log('video kw="A.MP4" (大写路径查):', JSON.stringify(runVideo('A.MP4', 1).map(r=>r.Title)));
console.log('video kw="MOVIE" (大写标题查):', JSON.stringify(runVideo('MOVIE', 1).map(r=>r.Title)));
console.log('OK: video 大小写不敏感查询无异常');
