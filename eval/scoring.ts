export function includesClaim(answer: string, claim: string) {
  // Boundaries prevent 2 bar from matching 2.2 bar, or a model/number suffix from counting as the gold value.
  const literal = claim.replace(/[.*+?^$${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}])(?<!\\d\\.)${literal}(?![\\p{L}\\p{N}]|\\.\\d)`, "iu").test(answer);
}
