export interface Tree extends Iterable<[string, Buffer]> {
  get(path: string): Buffer | undefined;
  has(path: string): boolean;
  keys(): IterableIterator<string>;
  executable?(path: string): boolean;
}
export interface Checkout extends Tree {
  close?(): Promise<void>;
}
export interface SourceHost {
  head(options?: { requirePush?: boolean }): Promise<{ sha: string; branch: string }>;
  checkout(sha: string): Promise<Checkout>;
}
