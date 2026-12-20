import { useState, useEffect } from "react";
import { Type, RefreshCw, AlertCircle, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";

export function FontPreview({ url, fileName }: { url: string; fileName: string }) {
  const [fontFamily, setFontFamily] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sampleText, setSampleText] = useState("The quick brown fox jumps over the lazy dog 0123456789");
  const [fontSize, setFontSize] = useState(32);

  useEffect(() => {
    let cancelled = false;
    const uniqueName = `fileit-font-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    let loadedFace: FontFace | null = null;

    async function loadFont() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Failed to fetch font (HTTP ${res.status})`);
        const buffer = await res.arrayBuffer();
        const face = new FontFace(uniqueName, buffer);
        await face.load();
        if (cancelled) return;
        document.fonts.add(face);
        loadedFace = face;
        setFontFamily(`"${uniqueName}", sans-serif`);
      } catch (err: any) {
        if (!cancelled) setError(err?.message || "Could not render font file.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadFont();
    return () => {
      cancelled = true;
      if (loadedFace) {
        try {
          document.fonts.delete(loadedFace);
        } catch (err) {
          console.warn("Font cleanup warning:", err);
        }
      }
    };
  }, [url]);

  return (
    <div className="bg-card rounded-2xl border border-border overflow-hidden w-full">
      <div className="px-4 py-2.5 border-b border-border bg-secondary/30 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
            <Type className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-foreground truncate">{fileName}</p>
            <p className="text-[11px] text-muted-foreground font-mono tabular-nums">
              Live font specimen · {fontSize}px
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3 w-48">
          <span className="text-[11px] font-mono text-muted-foreground">Size</span>
          <Slider
            min={14}
            max={72}
            step={1}
            value={[fontSize]}
            onValueChange={([val]) => setFontSize(val)}
          />
        </div>
      </div>

      <div className="p-6 space-y-6">
        {loading ? (
          <div className="flex flex-col items-center justify-center py-16 gap-3 text-muted-foreground">
            <RefreshCw className="w-6 h-6 animate-spin text-primary" />
            <p className="text-xs">Loading font specimen...</p>
          </div>
        ) : error ? (
          <div className="flex flex-col items-center justify-center py-14 gap-3 text-center">
            <AlertCircle className="w-7 h-7 text-destructive" />
            <p className="text-sm font-semibold text-foreground">Could not preview font</p>
            <p className="text-xs text-muted-foreground">{error}</p>
            <Button size="sm" asChild className="rounded-lg">
              <a href={url} download={fileName}>
                <Download className="w-3.5 h-3.5 mr-1.5" />
                Download Font
              </a>
            </Button>
          </div>
        ) : (
          <>
            <Input
              value={sampleText}
              onChange={(e) => setSampleText(e.target.value)}
              placeholder="Type custom preview text..."
              className="rounded-lg text-sm"
            />
            <div
              className="p-6 rounded-xl border border-border bg-background text-foreground break-words leading-snug min-h-[160px]"
              style={{ fontFamily: fontFamily || "inherit", fontSize: `${fontSize}px` }}
            >
              {sampleText}
            </div>
            <div
              className="p-4 rounded-xl border border-border bg-muted/20 text-foreground/85 text-sm leading-relaxed space-y-1.5"
              style={{ fontFamily: fontFamily || "inherit" }}
            >
              <p>ABCDEFGHIJKLMNOPQRSTUVWXYZ</p>
              <p>abcdefghijklmnopqrstuvwxyz</p>
              <p>0123456789 !@#$%^&amp;*()-_=+[]{}|;:'",.&lt;&gt;/?</p>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
