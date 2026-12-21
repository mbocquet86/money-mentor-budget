// Merchant keyword rules: turn a raw bank description into a merchant name,
// category and transaction type.

import type { MerchantRule, TxnType } from "../types.ts";

export interface RuleResult {
  merchant: string;
  category_id: number | null;
  type: TxnType;
  rule_id: number | null;
}

export function ruleMatches(rule: Pick<MerchantRule, "pattern" | "match_type">, description: string): boolean {
  const d = description.toLowerCase();
  const p = rule.pattern.toLowerCase();
  switch (rule.match_type) {
    case "contains": return d.includes(p);
    case "starts_with": return d.startsWith(p);
    case "regex":
      try { return new RegExp(rule.pattern, "i").test(description); } catch { return false; }
  }
}

/** Strip card/terminal noise to get a readable merchant: "WOOLWORTHS 1234 BONDI NS AUS Card xx1234" -> "Woolworths Bondi". */
export function cleanMerchant(description: string): string {
  const words = description
    .replace(/\b(value date|card|xx\d+|eftpos|visa|debit|purchase|pos|aus|au|nsw|ns|vic|qld|wa|sa|tas|act|nt|tap and pay|contactless)\b/gi, " ")
    .replace(/[0-9#*/:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .slice(0, 3);
  const s = words.join(" ");
  return s ? s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) : description;
}

/**
 * Apply rules in priority order (lowest number first, then lowest id). The first
 * match wins. With no match, money in is income and money out is an expense.
 */
export function applyRules(description: string, amountCents: number, rules: MerchantRule[]): RuleResult {
  const sorted = [...rules].sort((a, b) => a.priority - b.priority || a.id - b.id);
  for (const r of sorted) {
    if (!ruleMatches(r, description)) continue;
    let type: TxnType = r.txn_type ?? (amountCents >= 0 ? "income" : "expense");
    // A spending rule (a shop with a category) matching money coming back is a refund.
    if (amountCents > 0 && (r.txn_type === "expense" || (!r.txn_type && r.category_id !== null))) type = "refund";
    return { merchant: r.merchant_name ?? cleanMerchant(description), category_id: r.category_id, type, rule_id: r.id };
  }
  return { merchant: cleanMerchant(description), category_id: null, type: amountCents >= 0 ? "income" : "expense", rule_id: null };
}
