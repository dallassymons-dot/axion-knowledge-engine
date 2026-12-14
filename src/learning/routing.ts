import { sameScope, type Intent, type Scope } from "./intent.ts";
import type { Expert, Review } from "./model.ts";

export type RouteSuggestion = {
  expertRef: string | null;
  reason: "existing_review_owner" | "product_owner" | "category_owner" | "department_owner" | "manual";
};

export function routeExpert(scope: Scope, intent: Intent, experts: readonly Expert[],
  review: Review | undefined, maxLoad: number, confirmed: boolean): RouteSuggestion {
  const manual = { expertRef: null, reason: "manual" } as const;
  if (!confirmed) return manual;
  const scoped = experts.filter((expert) => sameScope(scope, expert));
  const candidates = scoped.filter((expert) => scoped.filter(({ id }) => id === expert.id).length === 1 && expert.active && expert.authorised &&
    expert.available !== false && (expert.openReviews === undefined || expert.openReviews < maxLoad) &&
    (!expert.products.length || (intent.products.length > 0 && intent.products.every((product) => expert.products.includes(product)))));
  if (review?.state === "open" && sameScope(scope, review) && candidates.some(({ id }) => id === review.ownerId))
    return { expertRef: review.ownerId!, reason: "existing_review_owner" };
  const tiers = [
    { reason: "product_owner", candidates: candidates.filter((expert) => expert.role === "assigned" && expert.products.length > 0) },
    { reason: "category_owner", candidates: candidates.filter((expert) => expert.role === "assigned" && !expert.products.length) },
    { reason: "department_owner", candidates: candidates.filter((expert) => expert.role === "department_owner") },
  ] as const;
  const tier = tiers.find((tier) => tier.candidates.length);
  if (!tier) return manual;
  if (tier.candidates.length === 1) return { expertRef: tier.candidates[0].id, reason: tier.reason };
  if (tier.candidates.some(({ openReviews }) => openReviews === undefined)) return manual;
  const ordered = tier.candidates.toSorted((a, b) => a.openReviews! - b.openReviews!);
  return ordered[0].openReviews === ordered[1].openReviews ? manual : { expertRef: ordered[0].id, reason: tier.reason };
}
