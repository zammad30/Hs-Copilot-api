import { Injectable } from "@nestjs/common";
import type { PathLevel } from "../../common/classification/classification-constants.js";
import { checkImportCode, formatHsCode } from "../../common/hs-code/hs-code.js";
import type { ImportCodeCheck } from "../../common/hs-code/hs-code.js";
import type { Jurisdiction } from "../../common/jurisdictions/jurisdiction.js";

// The tariff seam (contract, Destinations and Classification path). Phase 5 has
// no tariff data, so every destination is sample only: the code check is the
// length rule alone and every path level is marked `isSample`. Phase 7 puts the
// verified data sources behind these same methods, per destination.
@Injectable()
export class TariffService {
  // True for a destination without a verified data source. Evidence, the national
  // path level and the model of a result are `isSample` for such a destination.
  isSampleOnly(_jurisdiction: Jurisdiction): boolean {
    return true;
  }

  // The length rule of the destination. With real data (Phase 7) a code that is
  // not in the tariff is also refused ("Unknown code for this destination").
  checkImportCode(jurisdiction: Jurisdiction, input: string): ImportCodeCheck {
    return checkImportCode(jurisdiction, input);
  }

  // The path of an effective code, chapter down to the national line, in the
  // dotted form (contract, Classification path). The titles are placeholders, so
  // every level is marked as sample data. A 6 digit code has no national level of
  // its own.
  buildPath(jurisdiction: Jurisdiction, digits: string): PathLevel[] {
    if (!/^[0-9]{6,12}$/.test(digits)) {
      throw new RangeError("A path needs a code of 6 to 12 digits");
    }
    const isSample = this.isSampleOnly(jurisdiction);
    const levels: PathLevel[] = [
      {
        level: "chapter",
        code: digits.slice(0, 2),
        title: `Chapter ${digits.slice(0, 2)} (sample title)`,
        isSample,
      },
      {
        level: "heading",
        code: digits.slice(0, 4),
        title: `Heading ${digits.slice(0, 4)} (sample title)`,
        isSample,
      },
      {
        level: "subheading",
        code: formatHsCode(digits.slice(0, 6)),
        title: `Subheading ${formatHsCode(digits.slice(0, 6))} (sample title)`,
        isSample,
      },
    ];
    if (digits.length > 6) {
      levels.push({
        level: "national",
        code: formatHsCode(digits),
        title: `National line ${formatHsCode(digits)} (sample title)`,
        isSample,
      });
    }
    return levels;
  }
}
