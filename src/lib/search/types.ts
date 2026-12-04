import type { Division } from "../rules.ts";

/** Which jobs a person may find. Built from the same access rules the job screens use (see scopeFor). */
export type SearchScope =
  | { kind: "all" }                                            // admin, CSR, accounting
  | { kind: "estimator"; userId: string }                      // their own jobs
  | { kind: "pm"; userId: string; divisions: Division[] }      // their divisions' jobs from contract onward
  | { kind: "crew"; userId: string };                          // jobs with a confirmed trade assigned to them

export type SearchCriteria = {
  /** Words that must each match a name or part of the address. */
  tokens: string[];
  /** Last digits of a phone number (4 or more). */
  phoneDigits: string | null;
  jobNumber: number | null;
  /** Crew leaders can match on the address only, never on a customer's name or phone. */
  addressOnly: boolean;
};

/** What a store returns before the result is shaped for the person asking. */
export type SearchRow = {
  jobId: string; jobNumber: number; stage: string; jobType: string; divisions: Division[];
  firstName: string; lastName: string; phone: string | null; phoneDigits: string | null;
  street: string; city: string; zip: string;
};

export type SearchHit = {
  jobId: string; jobNumber: number; stage: string; jobType: string; divisions: Division[];
  address: string;
  /** Null for crew leaders. */
  customerName: string | null;
  /** Shown only when the search matched the phone number. Null for crew leaders. */
  phone: string | null;
  matchedOn: "job" | "customer" | "address" | "phone";
};

export interface SearchStore {
  /** Rows matching the criteria inside the scope, newest job first, at most `limit`. */
  findJobs(scope: SearchScope, criteria: SearchCriteria, limit: number): Promise<SearchRow[]>;
  pmDivisions(userId: string): Promise<Division[]>;
}
