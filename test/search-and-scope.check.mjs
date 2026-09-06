// 验证：搜索字段映射（issue 4）+ 有效影片路径口径（issue 1/2）
import Database from 'better-sqlite3'

const db = new Database(':memory:')
db.exec(`
CREATE TABLE metadata (
  DataID INTEGER PRIMARY KEY AUTOINCREMENT, DBId INTEGER, Title TEXT, Path TEXT,
  DataType INT DEFAULT 0, Genre TEXT, HideSync INT DEFAULT 0, FavoriteCount INT DEFAULT 0, Grade REAL DEFAULT 0
);
CREATE TABLE metadata_video (
  MVID INTEGER PRIMARY KEY AUTOINCREMENT, DataID INTEGER, VID VARCHAR(500),
  Series TEXT, Director TEXT, Studio TEXT, ImageUrls TEXT DEFAULT '', WebUrl TEXT, WebType TEXT
);
`)

const insM = db.prepare('INSERT INTO metadata (DBId,Title,Path,DataType,Genre,HideSync) VALUES (?,?,?,?,?,?)')
const insV = db.prepare('INSERT INTO metadata_video (DataID,VID,Director,Studio,Series,ImageUrls,WebUrl) VALUES (?,?,?,?,?,?,?)')

// 1) 有效影片：有本地路径，番号含 ipx，未同步
insM.run(1, 'IPX 作品', 'D:\\v\\ipx-001.mp4', 0, '剧情', 0)
insV.run(1, 'IPX-001', '导演A', 'StudioA', 'SeriesA', '', '')
// 2) 无效影片：无本地路径，番号含 ipx（合并库留下的脏数据，不应被搜到）
insM.run(1, 'IPX 脏数据', '', 0, '剧情', 0)
insV.run(2, 'IPX-002', '导演A', 'StudioA', 'SeriesA', '', '')
// 3) 有效影片但已标记 HideSync
insM.run(1, 'IPX 已标记不同步', 'D:\\v\\ipx-003.mp4', 0, '剧情', 1)
insV.run(3, 'IPX-003', '导演A', 'StudioA', 'SeriesA', '', '')
// 4) 普通影片（不含 ipx）
insM.run(1, 'ABC 普通', 'D:\\v\\abc-001.mp4', 0, '动作', 0)
insV.run(4, 'ABC-001', '导演B', 'StudioB', 'SeriesB', '', '')

const HAS_PATH = `(m.Path IS NOT NULL AND m.Path <> '')`
const VALID = `m.DataType=0 AND ${HAS_PATH}`

const SEARCH_FIELD_SQL = {
  code: 'v.VID LIKE @fv',
  vid: 'v.VID LIKE @fv',
  title: 'm.Title LIKE @fv',
  path: 'm.Path LIKE @fv',
  director: 'v.Director LIKE @fv',
  studio: 'v.Studio LIKE @fv',
  series: 'v.Series LIKE @fv',
  label: 'EXISTS (SELECT 1 FROM metadata_to_label sf_l WHERE sf_l.DataID=m.DataID AND sf_l.LabelName LIKE @fv)',
  actor: 'EXISTS (SELECT 1 FROM metadata_to_actor sf_a INNER JOIN actor_info sf_ai ON sf_ai.ActorID=sf_a.ActorID WHERE sf_a.DataID=m.DataID AND sf_ai.ActorName LIKE @fv)',
}

// 字段搜索优先：命中已知字段时不再叠加通用关键字匹配（与 metadata.repo 逻辑一致）
function search(field, kw, { hideNoPath = true, hideSync = false } = {}) {
  const where = ['m.DBId=@dbId', 'm.DataType=@dataType']
  const args = { dbId: 1, dataType: 0 }
  let fieldSearchApplied = false
  const expr = field ? SEARCH_FIELD_SQL[String(field).toLowerCase()] : undefined
  if (expr) { where.push(expr); args.fv = `%${kw}%`; fieldSearchApplied = true }
  if (!fieldSearchApplied && kw) {
    where.push('(m.Title LIKE @kw OR v.VID LIKE @kw OR m.Path LIKE @kw)')
    args.kw = `%${kw}%`
  }
  if (hideNoPath) where.push(HAS_PATH)
  if (hideSync) where.push('(m.HideSync IS NULL OR m.HideSync=0)')
  const sql = `SELECT m.DataID, m.Title, v.VID FROM metadata m
    LEFT JOIN metadata_video v ON v.DataID=m.DataID
    WHERE ${where.join(' AND ')} ORDER BY m.DataID`
  return db.prepare(sql).all(args)
}

let pass = 0, fail = 0
function check(name, cond, extra = '') {
  if (cond) { console.log(`  PASS  ${name}`); pass++ }
  else { console.log(`  FAIL  ${name} ${extra}`); fail++ }
}

console.log('\n[issue 4] 搜索字段映射')
// 注：HideSync=1 只影响「扫描新增」，不隐藏片库展示，故 DataID=3 仍应出现在搜索结果中
const r1 = search('code', 'ipx')
check('搜索 code=ipx 命中 2 条（有效影片，含 HideSync 的 3）', r1.length === 2, `实际=${r1.length} ${JSON.stringify(r1)}`)
check('排除了无路径的 IPX-002 脏数据', !r1.some(r => r.DataID === 2))
check('大小写不敏感（ipx 匹配大写的 IPX-001/003）', r1.every(r => /^IPX-/.test(r.VID)))

const r2 = search('title', 'ipx')
check('搜索 title=ipx 命中（模糊匹配标题）', r2.length === 2, `实际=${r2.length}`)
check('title 搜索命中 IPX 作品', r2.some(r => r.Title === 'IPX 作品'), `实际=${JSON.stringify(r2.map(r=>r.Title))}`)

const r3 = search('studio', 'StudioA')
check('studio 字段（在 metadata_video 上，别名 v）可搜到 2 条', r3.length === 2, `实际=${r3.length}`)
check('studio 搜索不被通用 keyword 条件误过滤', r3.length > 0)

const rDir = search('director', '导演A')
check('director 字段可搜', rDir.length === 2, `实际=${rDir.length}`)

const r4 = search('code', 'ABC')
check('搜索 ABC 命中普通影片', r4.length === 1 && r4[0].VID === 'ABC-001')
check('未知字段被安全忽略，不报 SQL 错误', (() => {
  try { return search('nonexistent', 'x').length >= 0 } catch { return false }
})())

console.log('\n[issue 1] 扫描新增：仅在有效影片里筛未同步')
const unsynced = db.prepare(`SELECT m.DataID FROM metadata m
  INNER JOIN metadata_video v ON v.DataID=m.DataID
  WHERE m.DBId=@dbId AND ${VALID} AND v.VID IS NOT NULL AND v.VID<>''
    AND (m.Title IS NULL OR m.Title='' OR v.WebUrl IS NULL OR v.WebUrl='' OR v.ImageUrls IS NULL OR v.ImageUrls='')
    AND (m.HideSync IS NULL OR m.HideSync=0)`).all({ dbId: 1 })
check('未同步且有效 = 2 条（IPX-001 + ABC-001）', unsynced.length === 2, `实际=${unsynced.length} ${JSON.stringify(unsynced)}`)
check('不含无路径的 IPX-002 脏数据', !unsynced.some(r => r.DataID === 2))
check('不含 HideSync=1 的 IPX-003', !unsynced.some(r => r.DataID === 3))

console.log('\n[issue 2] 分类/演员计数限定有效影片')
const cnt = (sql) => db.prepare(sql).get(1).c
check('类型去重计数（有效影片）= 2', cnt(`SELECT COUNT(DISTINCT m.Genre) AS c FROM metadata m WHERE m.DBId=? AND ${VALID} AND m.Genre<>''`) === 2)
check('工作室去重计数（有效影片）= 2', cnt(`SELECT COUNT(DISTINCT v.Studio) AS c FROM metadata_video v INNER JOIN metadata m ON m.DataID=v.DataID WHERE m.DBId=? AND ${VALID} AND v.Studio<>''`) === 2)
check('全量影片（有效）= 3', cnt(`SELECT COUNT(*) AS c FROM metadata m WHERE m.DBId=? AND ${VALID}`) === 3)

console.log(`\n结果: ${pass} passed, ${fail} failed\n`)
process.exit(fail ? 1 : 0)
