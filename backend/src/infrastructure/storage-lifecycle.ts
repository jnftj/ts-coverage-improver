export interface StorageLifecycle {
  lockWorker(recoveringStorage?: boolean): () => void;
  maintainStorage(now?: number): void;
  checkIdentity(): void;
  close(): void;
}
