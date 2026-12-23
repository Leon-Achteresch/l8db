import type { SynonymInfo } from "@/lib/db/catalog";
import { resolveSynonym, type SynonymResolution, synonymKey } from "@/lib/synonyms";

const MAX_CHAIN = 20;

export function createSynonymResolver(
  all: SynonymInfo[],
): (synonym: SynonymInfo) => SynonymResolution {
  const index = new Map(all.map((item) => [synonymKey(item.owner, item.name), item]));
  const target = (item: SynonymInfo) => index.get(synonymKey(item.target_owner, item.target_name));
  return (synonym) => {
    const chain: SynonymInfo[] = [];
    let next = target(synonym);
    while (next && chain.length < MAX_CHAIN) {
      chain.push(next);
      next = target(next);
    }
    return resolveSynonym(synonym, chain);
  };
}
