import { Injectable } from "@nestjs/common";
import type { AgentRunStep } from "../../common/classification/classification-constants.js";
import { formatHsCode, toSampleImportCode } from "../../common/hs-code/hs-code.js";
import { TariffService } from "../tariff/tariff.service.js";
import type { TariffSearchResult } from "../tariff/tariff.service.js";
import { ClassificationEngine } from "./classification-engine.js";
import type {
  CandidateResult,
  ClassificationResult,
  ClassifyInput,
  EvidenceResult,
} from "./classification-engine.js";

interface SampleEntry {
  readonly keywords: readonly string[];
  readonly hs6: string;
  readonly title: string;
  readonly alternatives: readonly { readonly hs6: string; readonly title: string }[];
}

// Placeholder knowledge, not a tariff. The first 6 digits are real HS codes with
// short descriptions, kept only so a demo looks plausible. The titles say
// "(sample)", the result is `isSample` everywhere and the national digits are
// placeholders (contract, Destinations).
const SAMPLE_ENTRIES: readonly SampleEntry[] = [
  {
    keywords: ["headphone", "earphone", "earbud", "headset"],
    hs6: "851830",
    title: "Headphones and earphones (sample)",
    alternatives: [
      { hs6: "851762", title: "Data transmission and reception apparatus (sample)" },
      { hs6: "851821", title: "Single loudspeakers (sample)" },
    ],
  },
  {
    keywords: ["smartphone", "mobile phone", "cell phone"],
    hs6: "851713",
    title: "Smartphones (sample)",
    alternatives: [
      { hs6: "851714", title: "Other telephones for cellular networks (sample)" },
      { hs6: "851762", title: "Data transmission and reception apparatus (sample)" },
    ],
  },
  {
    keywords: ["laptop", "notebook computer"],
    hs6: "847130",
    title: "Portable data processing machines (sample)",
    alternatives: [
      { hs6: "847141", title: "Other data processing machines (sample)" },
      { hs6: "847160", title: "Input or output units (sample)" },
    ],
  },
  {
    keywords: ["t-shirt", "tshirt"],
    hs6: "610910",
    title: "T-shirts of cotton, knitted (sample)",
    alternatives: [
      { hs6: "610990", title: "T-shirts of other textile materials, knitted (sample)" },
      { hs6: "610510", title: "Men's shirts of cotton, knitted (sample)" },
    ],
  },
  {
    keywords: ["sneaker", "running shoe", "trainer"],
    hs6: "640411",
    title: "Sports footwear with textile uppers (sample)",
    alternatives: [
      { hs6: "640419", title: "Other footwear with textile uppers (sample)" },
      { hs6: "640399", title: "Other footwear with leather uppers (sample)" },
    ],
  },
  {
    keywords: ["coffee"],
    hs6: "090121",
    title: "Roasted coffee, not decaffeinated (sample)",
    alternatives: [
      { hs6: "090111", title: "Coffee, not roasted (sample)" },
      { hs6: "210111", title: "Coffee extracts and concentrates (sample)" },
    ],
  },
];

const FALLBACK: SampleEntry = {
  keywords: [],
  hs6: "392690",
  title: "Other articles of plastics (sample)",
  alternatives: [
    { hs6: "732690", title: "Other articles of iron or steel (sample)" },
    { hs6: "761699", title: "Other articles of aluminium (sample)" },
  ],
};

// Fixed ranked confidences, one decimal: a keyword match, then no match.
const MATCHED_CONFIDENCES = [88.5, 7.5, 3.0] as const;
const FALLBACK_CONFIDENCES = [41.0, 22.5, 12.0] as const;

const STEPS: readonly AgentRunStep[] = [
  {
    id: "extract",
    title: "Extract product attributes",
    detail: "Read the description and attributes (sample run)",
    state: "done",
  },
  {
    id: "search",
    title: "Search tariff headings",
    detail: "Looked up sample headings, no real tariff was searched",
    state: "done",
  },
  {
    id: "notes",
    title: "Apply heading notes",
    detail: "Applied sample notes, no real heading notes were used",
    state: "done",
  },
  {
    id: "rank",
    title: "Rank candidates",
    detail: "Ranked 3 sample candidates",
    state: "done",
  },
];

export const STUB_MODEL = { version: "stub-1", isSample: true } as const;

// The Phase 5 engine: deterministic and offline. The same input always gives the
// same result, so tests and the seed can rely on it. It looks for a keyword in
// the lowercase description, material and intended use.
@Injectable()
export class StubClassificationEngine extends ClassificationEngine {
  constructor(private readonly tariff: TariffService) {
    super();
  }

  async classify(input: ClassifyInput): Promise<ClassificationResult> {
    const text = [input.description, input.attributes.material, input.attributes.intendedUse]
      .filter((part): part is string => part !== undefined)
      .join(" ")
      .toLowerCase();
    // A destination with imported tariff data gets real codes and real tariff text
    // from a full-text search. Nothing matched, or no data, or a sample destination:
    // the sample behavior below, unchanged.
    const found = await this.tariff.searchCandidates(
      input.jurisdiction,
      text,
      MATCHED_CONFIDENCES.length,
    );
    if (found !== undefined) {
      return realResult(found);
    }
    return this.sampleResult(input, text);
  }

  private sampleResult(input: ClassifyInput, text: string): ClassificationResult {
    const matched = SAMPLE_ENTRIES.find((entry) =>
      entry.keywords.some((keyword) => text.includes(keyword)),
    );
    const entry = matched ?? FALLBACK;
    const confidences = matched === undefined ? FALLBACK_CONFIDENCES : MATCHED_CONFIDENCES;
    const body =
      matched === undefined
        ? "No sample keyword matched, so a generic sample code is suggested. This is deterministic sample data, not a real classification."
        : "A sample keyword matched the description. This is deterministic sample data, not a real classification.";

    const choices = [{ hs6: entry.hs6, title: entry.title }, ...entry.alternatives];
    const candidates: CandidateResult[] = choices.map((choice, index) => ({
      code: toSampleImportCode(choice.hs6, input.jurisdiction),
      title: choice.title,
      confidence: confidences[index] ?? 0,
      reasoning: [{ title: "Sample reasoning", body }],
    }));
    const heading = entry.hs6.slice(0, 4);
    const evidence: EvidenceResult[] = [
      {
        kind: "tariff_text",
        title: `Sample heading note for ${heading}`,
        reference: `SAMPLE-NOTE-${heading}`,
        excerpt: "Sample excerpt. Not a real tariff text.",
        isSample: true,
      },
      {
        kind: "ruling",
        title: "Sample ruling",
        reference: "SAMPLE-RULING-0001",
        excerpt: "Sample ruling summary. Not a real ruling.",
        isSample: true,
      },
    ];
    const top = candidates[0];
    if (top === undefined) {
      throw new Error("The stub engine always has a first candidate");
    }
    return {
      suggestedCode: top.code,
      confidence: top.confidence,
      candidates,
      evidence,
      model: STUB_MODEL,
      steps: STEPS,
    };
  }
}

const REAL_STEPS: readonly AgentRunStep[] = [
  {
    id: "extract",
    title: "Extract product attributes",
    detail: "Read the description and attributes (stub engine, no AI model)",
    state: "done",
  },
  {
    id: "search",
    title: "Search tariff headings",
    detail: "Searched the imported tariff text by keywords",
    state: "done",
  },
  {
    id: "notes",
    title: "Apply heading notes",
    detail: "No heading notes were applied by the stub engine",
    state: "done",
  },
  {
    id: "rank",
    title: "Rank candidates",
    detail: "Ranked the best keyword matches, not a model probability",
    state: "done",
  },
];

const REAL_TARIFF_URL = "https://hts.usitc.gov/";
const EXCERPT_MAX = 500;

// The result for a destination with imported tariff data. The codes and the tariff
// text are real. The confidences stay fixed ranks and `model.isSample` stays true,
// because the engine is still the stub and a keyword match is not a probability.
// There is no ruling evidence: no ruling source is verified (contract, Destinations).
function realResult(found: TariffSearchResult): ClassificationResult {
  const candidates: CandidateResult[] = found.candidates.map((candidate, index) => ({
    code: candidate.code,
    title: candidate.title,
    confidence: MATCHED_CONFIDENCES[index] ?? 0,
    reasoning: [
      {
        title: "Keyword match",
        body: "The description shares words with the tariff text of this line. The confidence is a fixed rank of the stub engine, not a model probability.",
      },
    ],
  }));
  const top = candidates[0];
  const topHit = found.candidates[0];
  if (top === undefined || topHit === undefined) {
    throw new Error("A search result always has a first candidate");
  }
  const heading = top.code.slice(0, 4);
  const evidence: EvidenceResult[] = [
    {
      kind: "tariff_text",
      title: `Heading ${heading} (${found.source})`,
      reference: `${found.source} ${found.editionLabel}, ${formatHsCode(top.code)}`,
      excerpt: topHit.headingText.slice(0, EXCERPT_MAX),
      sourceUrl: REAL_TARIFF_URL,
      isSample: false,
    },
  ];
  return {
    suggestedCode: top.code,
    confidence: top.confidence,
    candidates,
    evidence,
    model: STUB_MODEL,
    steps: REAL_STEPS,
  };
}
