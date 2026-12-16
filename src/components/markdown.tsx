import { type ReactNode, useMemo } from "react";
import { type MdInline, parseMarkdown, safeHref } from "@/lib/markdown";
import { cn } from "@/lib/utils";

interface MarkdownMark {
  text: string;
  color: string;
}

function renderText(value: string, marks: MarkdownMark[] | undefined): ReactNode {
  if (!marks?.length || !value.includes("\uE000")) return value;
  return value.split(/\uE000(\d+)\uE001/).map((part, index) => {
    if (index % 2 === 0) return part;
    const mark = marks[Number(part)];
    return mark ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: parts have no identity besides their position
      <span key={index} className="font-medium" style={{ color: mark.color }}>
        {mark.text}
      </span>
    ) : null;
  });
}

function renderInline(nodes: MdInline[], marks?: MarkdownMark[]): ReactNode {
  return nodes.map((node, index) => {
    if (node.t === "text") return <span key={index}>{renderText(node.v, marks)}</span>;
    if (node.t === "strong") {
      return (
        <strong key={index} className="font-semibold text-foreground">
          {renderInline(node.children, marks)}
        </strong>
      );
    }
    if (node.t === "em") {
      return <em key={index}>{renderInline(node.children, marks)}</em>;
    }
    if (node.t === "code") {
      return (
        <code
          key={index}
          className="rounded-xl bg-muted px-1 py-0.5 font-mono text-[0.85em] text-foreground"
        >
          {node.v}
        </code>
      );
    }
    const href = safeHref(node.href);
    if (!href) return <span key={index}>{renderInline(node.children, marks)}</span>;
    return (
      <a
        key={index}
        href={href}
        target="_blank"
        rel="noreferrer"
        className="text-foreground underline underline-offset-3 hover:text-primary"
      >
        {renderInline(node.children, marks)}
      </a>
    );
  });
}

const HEADING = {
  1: "mt-4 text-xl font-semibold tracking-tight text-foreground first:mt-0",
  2: "mt-4 text-base font-semibold tracking-tight text-foreground first:mt-0",
  3: "mt-3 text-sm font-semibold text-foreground first:mt-0",
  4: "mt-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground first:mt-0",
} as const;

export function Markdown({
  source,
  className,
  marks,
}: {
  source: string;
  className?: string;
  marks?: MarkdownMark[];
}) {
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  return (
    <div className={cn("text-sm leading-relaxed text-muted-foreground", className)}>
      {blocks.map((block, index) => {
        if (block.t === "h") {
          const Tag = `h${block.level}` as "h1" | "h2" | "h3" | "h4";
          return (
            <Tag key={index} className={HEADING[block.level]}>
              {renderInline(block.children, marks)}
            </Tag>
          );
        }
        if (block.t === "ul") {
          return (
            <ul key={index} className="mt-2 list-disc space-y-1 pl-5 first:mt-0">
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>{renderInline(item, marks)}</li>
              ))}
            </ul>
          );
        }
        if (block.t === "ol") {
          return (
            <ol
              key={index}
              start={block.start}
              className="mt-2 list-decimal space-y-1 pl-5 first:mt-0"
            >
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>{renderInline(item, marks)}</li>
              ))}
            </ol>
          );
        }
        if (block.t === "quote") {
          return (
            <blockquote key={index} className="mt-2 border-l-2 pl-3 first:mt-0">
              {renderInline(block.children, marks)}
            </blockquote>
          );
        }
        if (block.t === "table") {
          const cell = (column: number) =>
            block.align[column] === "right"
              ? "text-right"
              : block.align[column] === "center"
                ? "text-center"
                : "text-left";
          return (
            <table key={index} className="mt-2 w-full text-xs first:mt-0">
              {block.head.some((head) => head.length > 0) && (
                <thead>
                  <tr>
                    {block.head.map((head, column) => (
                      <th key={column} className={cn("py-1 font-medium", cell(column))}>
                        {renderInline(head, marks)}
                      </th>
                    ))}
                  </tr>
                </thead>
              )}
              <tbody>
                {block.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {row.map((value, column) => (
                      <td
                        key={column}
                        className={cn(
                          "py-1 tabular-nums",
                          cell(column),
                          column > 0 && "text-foreground",
                        )}
                      >
                        {renderInline(value, marks)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          );
        }
        if (block.t === "hr") {
          return <hr key={index} className="my-4 border-border" />;
        }
        if (block.t === "pre") {
          return (
            <pre
              key={index}
              className="mt-3 overflow-x-auto rounded-xl bg-muted px-3 py-2 font-mono text-xs text-foreground first:mt-0"
            >
              {block.v}
            </pre>
          );
        }
        return (
          <p key={index} className="mt-2 first:mt-0">
            {renderInline(block.children, marks)}
          </p>
        );
      })}
    </div>
  );
}
