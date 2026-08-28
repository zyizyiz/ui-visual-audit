export type DesignProvider = "figma" | "lanhu";

export interface DesignSource {
  provider: DesignProvider;
  url: string;
  fileKey?: string;
  nodeId?: string;
  lanhuUrl?: string;
  lanhuProjectId?: string;
}

function figmaNodeId(value: string | null): string | undefined {
  if (!value) return undefined;
  const decoded = decodeURIComponent(value);
  return decoded.includes(":") ? decoded : decoded.replace(/-/g, ":");
}

function lanhuHashParams(url: URL): URLSearchParams {
  const query = url.hash.includes("?") ? url.hash.slice(url.hash.indexOf("?") + 1) : "";
  return new URLSearchParams(query);
}

function normalizedLanhuUrl(url: URL): string {
  const copy = new URL(url.href);
  copy.searchParams.delete("docId");
  const hashIndex = copy.hash.indexOf("?");
  if (hashIndex >= 0) {
    const hashPath = copy.hash.slice(0, hashIndex);
    const params = new URLSearchParams(copy.hash.slice(hashIndex + 1));
    params.delete("docId");
    copy.hash = `${hashPath}?${params.toString()}`;
  }
  return copy.href;
}

export function parseDesignUrl(value: string): DesignSource | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;

  if (url.hostname === "figma.com" || url.hostname.endsWith(".figma.com")) {
    const segments = url.pathname.split("/").filter(Boolean);
    const marker = segments.findIndex((segment) => segment === "file" || segment === "design");
    const fileKey = marker >= 0 ? segments[marker + 1] : undefined;
    if (!fileKey) return undefined;
    return {
      provider: "figma",
      url: url.href,
      fileKey,
      nodeId: figmaNodeId(url.searchParams.get("node-id")),
    };
  }

  if (url.hostname === "lanhuapp.com" || url.hostname.endsWith(".lanhuapp.com")) {
    const hashParams = lanhuHashParams(url);
    const lanhuProjectId = url.searchParams.get("pid") ?? hashParams.get("pid") ?? undefined;
    if (!lanhuProjectId) return undefined;
    return {
      provider: "lanhu",
      url: url.href,
      lanhuUrl: normalizedLanhuUrl(url),
      lanhuProjectId,
    };
  }

  return undefined;
}

export function findDesignUrls(text: string): DesignSource[] {
  const sources: DesignSource[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(/https?:\/\/[^\s<>"')]+/g)) {
    const source = parseDesignUrl(match[0].replace(/[.,;!?]+$/, ""));
    if (!source || seen.has(source.url)) continue;
    seen.add(source.url);
    sources.push(source);
  }
  return sources;
}

export function designMcpGuidance(source: DesignSource): string {
  if (source.provider === "figma") {
    return `Figma URL detected. Call figma/get_figma_data with fileKey=${source.fileKey}${source.nodeId ? ` and nodeId=${source.nodeId}` : ""}; then call figma/download_figma_images for the selected screen/frame and its image nodes. Save the PNG/assets locally, import the screen PNG with ui_audit_reference or uiva reference, then run ui_audit_compare or uiva compare.`;
  }
  return `Lanhu URL detected. Call lanhu/lanhu_get_designs first with url=${source.lanhuUrl}; select an exact design, then call lanhu/lanhu_get_ai_analyze_design_result for HTML/CSS and lanhu/lanhu_get_design_slices for assets. Save the design PNG/assets locally, import the PNG with ui_audit_reference or uiva reference, then run ui_audit_compare or uiva compare.`;
}
