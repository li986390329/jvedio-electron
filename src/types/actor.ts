// 来源：Sqlite.cs:207-234 actor_info 表
// ⚠️ 关键修正：三围字段是 Chest/Waist/Hipline，非 Bust/Waist/Hip；无 Alias 字段

export interface ActorInfo {
  ActorID: number
  ActorName: string
  Country: string
  Nation: string
  BirthPlace: string
  Birthday: string
  Age: number
  BloodType: string
  Height: number
  Weight: number
  Gender: number            // Gender 枚举
  Hobby: string
  Cup: string               // VARCHAR(1) 默认 'Z'
  Chest: number             // 旧计划误写 Bust，实为 Chest
  Waist: number
  Hipline: number            // 旧计划误写 Hip，实为 Hipline
  WebType: string
  WebUrl: string
  Grade: number
  ExtraInfo: string
  CreateDate: string
  UpdateDate: string
  ImageUrl: string          // ALTER 新增（Sqlite.SQL:12）：头像远程地址
  /** 头像本地落盘路径（Electron 版新增）：展示优先用它，缺失才回落 ImageUrl */
  ImagePath?: string
}
