/**
 * 磁盘分析快照的「是否重扫」决策（纯函数）。
 *
 * 抽出来是为了给切 Tab 卡顿这个修复加回归测试：面板用 v-else-if 挂载，
 * 每次切回来都重建组件。若 onMounted 无条件 load，就会对全库重复 statSync。
 * 这里把策略收成一条可测规则：
 *   - 同库已有快照 → 复用（非 force）
 *   - force（用户点「重新扫描」/ 删除后失效）→ 重扫
 *   - 换库 / 无快照 → 重扫
 */
export function shouldScan(
  snapshotDbId: number | null,
  dbId: number,
  force: boolean,
): boolean {
  return force || snapshotDbId !== dbId;
}
