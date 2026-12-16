import { type Role, roleAtLeast } from "@coachpotato/schema";
import { useQuery } from "@tanstack/react-query";
import { q } from "./queries";

/**
 * The signed-in user's role (AUTH-3). The UI only hides what a role can't use; the API enforces
 * every route on its own.
 */
export function useRole(): Role | null {
  return useQuery(q.me()).data?.user.role ?? null;
}

/** True when the signed-in user has at least `min`. */
export function useCan(min: Role): boolean {
  const role = useRole();
  return role !== null && roleAtLeast(role, min);
}
