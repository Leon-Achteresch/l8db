export function lazyRead(read: () => string, onRead?: (text: string) => void): () => string {
  let text: string | null = null;
  return () => {
    if (text === null) {
      text = read();
      onRead?.(text);
    }
    return text;
  };
}
