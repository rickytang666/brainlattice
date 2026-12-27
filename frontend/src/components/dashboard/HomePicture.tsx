import { useEffect, useRef, useState } from "react";

const SUBJECTS = [
  { words: ["chlorophyll", "photosynthesis", "glucose"], related: ["Light reactions", "Calvin cycle"] },
  { words: ["reparations", "Treaty of Versailles", "League of Nations"], related: ["Weimar Republic", "Woodrow Wilson"] },
  { words: ["hash function", "hash table", "linked list"], related: ["Collision", "Chaining"] },
  { words: ["demand", "market equilibrium", "supply"], related: ["Consumer surplus", "Producer surplus"] },
  { words: ["attention", "working memory", "long-term memory"], related: ["Cognitive load", "Encoding"] },
  { words: ["derivative", "definite integral", "continuity"], related: ["Fundamental theorem", "Antiderivative"] },
];

// each word on the page, and the concept dot its curve ends at
const ROWS = [
  { x: 110, y: 62, dotX: 372, dotY: 40 },
  { x: 96, y: 104, dotX: 392, dotY: 104 },
  { x: 104, y: 146, dotX: 372, dotY: 168 },
];

const SUBJECT_MS = 3000;
const LABEL = "fill-foreground stroke-background [paint-order:stroke] [stroke-width:5px] [stroke-linejoin:round]";

function capitalized(word: string): string {
  return word[0].toUpperCase() + word.slice(1);
}

export function HomePicture() {
  const svg = useRef<SVGSVGElement>(null);
  const paused = useRef(false);
  const [current, setCurrent] = useState(0);
  // widths in drawing units, one per word, because a guessed width cuts off long names
  const [widths, setWidths] = useState<number[] | null>(null);

  useEffect(() => {
    const measure = () => {
      const words = svg.current?.querySelectorAll<SVGTextElement>("[data-word]");
      if (words) setWidths(Array.from(words, (word) => word.getComputedTextLength()));
    };
    document.fonts.ready.then(measure);
    // the web font can arrive after the first measure
    document.fonts.addEventListener("loadingdone", measure);
    return () => document.fonts.removeEventListener("loadingdone", measure);
  }, []);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const interval = setInterval(() => {
      if (!paused.current) setCurrent((subject) => (subject + 1) % SUBJECTS.length);
    }, SUBJECT_MS);
    return () => clearInterval(interval);
  }, []);

  return (
    // below sm the drawing is cropped to the page and its three concepts, so the labels stay readable
    <div className="mt-10 mb-9 w-full max-w-[622px] overflow-hidden max-sm:aspect-[418/214]">
      <svg
        ref={svg}
        viewBox="58 0 622 214"
        role="img"
        aria-label="A PDF page with three highlighted terms, each linked to a concept in a small graph"
        className="block h-auto w-full fill-none font-sans text-[14px] [stroke-linecap:round] [stroke-linejoin:round] max-sm:w-[148.8%] max-sm:max-w-none"
        onPointerEnter={() => (paused.current = true)}
        onPointerLeave={() => (paused.current = false)}
      >
        <path
          className="fill-card stroke-graph-dot-near stroke-[1.5]"
          d="M66 12a6 6 0 0 1 6-6h128l16 16v178a6 6 0 0 1-6 6h-138a6 6 0 0 1-6-6z"
        />
        <path className="stroke-graph-dot-near stroke-[1.5]" d="M200 6v10a6 6 0 0 0 6 6h10" />
        <path
          className="stroke-border stroke-[4]"
          d="M82 34h64M82 58h19M82 76h118M82 100h6M82 118h106M82 142h13M82 160h118M82 178h72"
        />
        <path className="stroke-graph-line-near stroke-[1.75]" d="M380 40L402 104L380 168" />
        <path
          className="stroke-graph-line-near stroke-[1.75] max-sm:hidden"
          d="M402 104L508 72M380 40L508 72M402 104L508 138M380 168L508 138"
        />

        {SUBJECTS.map((subject, s) => (
          <g
            key={subject.words[1]}
            className={`transition-[opacity,visibility] duration-200 motion-reduce:transition-none ${
              s === current ? "visible opacity-100 delay-200" : "invisible opacity-0"
            }`}
          >
            {subject.words.map((word, row) => {
              const { y, dotX, dotY } = ROWS[row];
              const width = widths?.[s * ROWS.length + row];
              // a wide word starts further left, so its highlight ends inside the page outline
              const x = Math.min(ROWS[row].x, 205 - (width ?? 0));
              return (
                <g key={word}>
                  {width !== undefined && (
                    <>
                      <rect className="fill-highlight" x={x - 5} y={y - 11} width={width + 10} height={16} rx={3} />
                      <path
                        className="stroke-logo stroke-[1.5]"
                        d={`M${x + width + 5} ${y - 4}C${x + width + 95} ${y - 4} 280 ${dotY} ${dotX} ${dotY}`}
                      />
                    </>
                  )}
                  <text data-word x={x} y={y} className="fill-foreground text-[11.5px] font-medium">
                    {word}
                  </text>
                </g>
              );
            })}
            <text x={380} y={22} textAnchor="middle" className={LABEL}>
              {capitalized(subject.words[0])}
            </text>
            <text
              x={420}
              y={109}
              className={`${LABEL} font-semibold max-sm:[text-anchor:middle] max-sm:[transform:translate(-18px,24px)]`}
            >
              {capitalized(subject.words[1])}
            </text>
            <text x={380} y={195} textAnchor="middle" className={LABEL}>
              {capitalized(subject.words[2])}
            </text>
            <text x={521} y={76.5} className={`${LABEL} max-sm:hidden`}>
              {subject.related[0]}
            </text>
            <text x={521} y={142.5} className={`${LABEL} max-sm:hidden`}>
              {subject.related[1]}
            </text>
          </g>
        ))}

        <circle className="fill-graph-dot-near" cx={380} cy={40} r={8} />
        <circle className="fill-graph-dot-near" cx={380} cy={168} r={8} />
        <circle className="fill-logo" cx={402} cy={104} r={10} />
        <circle className="fill-graph-dot-near max-sm:hidden" cx={508} cy={72} r={6} />
        <circle className="fill-graph-dot-near max-sm:hidden" cx={508} cy={138} r={6} />
      </svg>
    </div>
  );
}
