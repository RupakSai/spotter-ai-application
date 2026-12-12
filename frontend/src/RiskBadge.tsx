import type { Risk } from "./api";
import { riskStyles } from "./trip";

/** Risk level shown with colour, shape and text so colour is never alone. */
export function RiskBadge({ risk, quiet }: { risk: Risk; quiet?: boolean }) {
  return (
    <span className={`risk-badge risk-${risk}${quiet ? " is-quiet" : ""}`}>
      <i
        aria-hidden="true"
        style={{ backgroundColor: riskStyles[risk].color }}
      />
      {riskStyles[risk].label}
    </span>
  );
}
