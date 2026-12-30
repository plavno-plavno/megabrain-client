import {useEffect,useState} from "react";
import {api} from "./api";
import type { InviteReview } from "../../src/shared/approval-inbox";
import type { RecurringTask } from "../../src/shared/recurring";
export function useReviews(account: string, enabled: boolean, open: boolean) {
  const [data, setData] = useState<{ account: string; invites: InviteReview[]; jobs: RecurringTask[]; failed: boolean }>();
  useEffect(() => {
    if (!enabled) return;
    let live = true,
      seq = 0;
    async function load() {
      const client = api();
      if (!client?.invitationReviews) return;
      const n = ++seq;
      const reviews = await client.invitationReviews().catch(() => undefined);
      const jobs: RecurringTask[] = [];
      let failed = !reviews?.ok;
      for (let page = 0; live && n === seq; page++) {
        const res = await client.listRecurring(page).catch(() => undefined);
        if (!res?.ok) {
          failed = true;
          break;
        }
        jobs.push(...res.value.filter((j) => !j.access && j.approval && j.status === "waiting_approval"));
        if (res.value.length < 100) break;
      }
      if (live && n === seq) setData({ account, invites: reviews?.ok ? reviews.value : [], jobs, failed });
    }
    void load();
    const refresh = () => void load();
    const timer = setInterval(refresh, open ? 10000 : 45000);
    window.addEventListener("focus", refresh);
    window.addEventListener("reviews.refresh", refresh);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("reviews.refresh", refresh);
    };
  }, [account, enabled, open]);
  return data?.account === account && enabled ? data : undefined;
}

