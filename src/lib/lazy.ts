import {
  type ComponentProps,
  type ComponentType,
  createElement,
  type ElementType,
  type FunctionComponent,
  type ReactNode,
  useEffect,
  useState,
} from "react";

interface Entry {
  loaded?: ComponentType<object>;
  fallback: ReactNode;
  preload: () => Promise<void>;
}

function LazyView({ entry, props }: { entry: Entry; props: object }) {
  const [, setReady] = useState(Boolean(entry.loaded));
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  useEffect(() => {
    let active = true;
    entry.preload().then(
      () => active && setReady(true),
      (error) => active && setFailure({ error }),
    );
    return () => {
      active = false;
    };
  }, [entry]);
  if (failure) throw failure.error;
  return entry.loaded ? createElement(entry.loaded, props) : entry.fallback;
}

export function lazy<T extends ElementType>(
  load: () => Promise<{ default: T }>,
  fallback: ReactNode = null,
): FunctionComponent<ComponentProps<T>> & { preload: () => Promise<void> } {
  let loading: Promise<void> | undefined;
  const entry: Entry = {
    fallback,
    preload: () => {
      loading ??= load().then(
        (module) => {
          entry.loaded = module.default as ComponentType<object>;
        },
        (error) => {
          loading = undefined;
          throw error;
        },
      );
      return loading;
    },
  };
  return Object.assign((props: ComponentProps<T>) => createElement(LazyView, { entry, props }), {
    preload: entry.preload,
  });
}
