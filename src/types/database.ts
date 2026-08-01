// 来源：Sqlite.cs:35-53 app_databases 表

export interface AppDatabase {
  DBId: number
  Name: string
  Count: number
  DataType: number      // DataType 枚举
  ImagePath: string
  ViewCount: number
  Hide: number          // 0-显示 1-隐藏
  ScanPath: string
  ExtraInfo: string
  CreateDate: string
  UpdateDate: string
}
