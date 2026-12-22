type DropHandler = (path: string) => void;

let handler: DropHandler | null = null;

export function setMigrationDropHandler(next: DropHandler): () => void {
  handler = next;
  return () => {
    if (handler === next) handler = null;
  };
}

export function takeMigrationDrop(paths: string[]): boolean {
  if (!handler || paths.length === 0) return false;
  handler(paths[0]);
  return true;
}
