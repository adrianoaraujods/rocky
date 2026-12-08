import type { SvgRangedFrame } from "@typbase/engine";

/**
 * A minimal readable text handle. Vue refs (`Ref<string>`) satisfy this shape
 * structurally, so both mnemo and Typbase can pass their refs unchanged.
 */
export interface TextRef {
  value: string;
}

/** Resolves the files a compile asked for (query JSON, embedded pages). */
export type TypstRequestHandler = (
  requests: import("@typbase/engine").TypstRequest[],
  spaceId: string,
) => Promise<boolean> | boolean;

export interface SourceRange {
  start: number;
  end: number;
}

/** One text or math node inside an HTML item. */
export interface HtmlTextSegment {
  segment: number;
  range: SourceRange;
  /** The rendered text length equals the source range length. */
  exact: boolean;
}

/** Markup and source mapping for one HTML item. */
export interface HtmlItemRender {
  hash: number;
  html: string;
  kind: "html" | "frame";
  segments: HtmlTextSegment[];
  inline: boolean;
}

/** One rendered flow item. */
export interface HtmlItemFrame {
  range: SourceRange;
  render: HtmlItemRender;
}

/** A MathML tooltip extracted from the compiled document. */
export interface HtmlMathTooltip {
  range: SourceRange;
  html: string;
  kind: "mathml";
}

export type RenderedFrame = SvgRangedFrame | HtmlItemFrame;
export type RenderedTooltip = SvgRangedFrame | HtmlMathTooltip;

export function isSvgFrame(frame: RenderedFrame): frame is SvgRangedFrame {
  return "svg" in frame.render;
}

export function isHtmlFrame(frame: RenderedFrame): frame is HtmlItemFrame {
  return "html" in frame.render;
}

export function isMathmlTooltip(tooltip: RenderedTooltip): tooltip is HtmlMathTooltip {
  return "html" in tooltip;
}
