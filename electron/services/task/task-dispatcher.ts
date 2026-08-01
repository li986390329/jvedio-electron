export interface TaskItem {
  id: string;
  name: string;
  type: string;
  state: number;
  progress: number;
  createTime: string;
  error?: string;
}
export interface TaskDispatcherConfig {
  concurrency: number;
  taskInterval: number;
  longPauseInterval?: number;
  longPauseDuration?: number;
  randomPauseMax?: number;
}
export class TaskDispatcher {
  private config: TaskDispatcherConfig;
  private queue: TaskItem[] = [];
  private running: TaskItem[] = [];
  private completedCount = 0;
  constructor(config: TaskDispatcherConfig) { this.config = config; }
  public addTask(_t: TaskItem): void { throw new Error('TODO'); }
  public start(): void { throw new Error('TODO'); }
  public pause(): void { throw new Error('TODO'); }
  public cancel(_id: string): boolean { throw new Error('TODO'); }
  public cancelAll(): void { throw new Error('TODO'); }
  public list(): TaskItem[] { throw new Error('TODO'); }
  public restart(_id: string): boolean { throw new Error('TODO'); }
}
export default TaskDispatcher;
