import type { ReactNode } from "react";

type Step = { key: string; label: string; href?: string };

export function OnboardingSteps({ steps, current, className, label, link }: {
  steps: readonly Step[];
  current: number;
  className: string;
  label: string;
  link?: (href: string, contents: ReactNode, attributes: {
    "aria-current": "step" | undefined; "data-current": boolean; "data-complete": boolean;
  }, key: string) => ReactNode;
}) {
  return <nav className={className} aria-label={label}>
    {steps.map((step, index) => {
      const attributes = { "aria-current": index === current ? "step" as const : undefined,
        "data-current": index === current, "data-complete": index < current };
      const contents = <><b aria-hidden="true">{index < current ? "✓" : index + 1}</b><span>{step.label}</span></>;
      return step.href && link
        ? link(step.href, contents, attributes, step.key)
        : <div key={step.key} {...attributes}>{contents}</div>;
    })}
  </nav>;
}
