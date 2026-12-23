interface VersionedText {
  getValue(): string;
  getVersionId(): number;
}

const texts = new WeakMap<VersionedText, { version: number; text: string }>();

export function modelText(model: VersionedText): string {
  const version = model.getVersionId();
  const cached = texts.get(model);
  if (cached?.version === version) return cached.text;
  const text = model.getValue();
  texts.set(model, { version, text });
  return text;
}
