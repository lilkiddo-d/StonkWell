"use client";

import { useBurnQueue, useWellToken } from "@/hooks/useProtocol";
import { useDeployment } from "@/lib/deployment";
import { fmtUsdc } from "@/lib/format";
import { tradeUrl } from "@/lib/links";

const C = 2 * Math.PI * 40;

export function FeeSplit() {
  const { deployment } = useDeployment();
  const queue = useBurnQueue();
  const { pending } = useWellToken();
  return (
    <div className="split">
      <div>
        <h2>Where every fee dollar goes</h2>
        <p>
          The protocol&apos;s share is capped at 30% in the Well contract. Governance can lower it and can never raise it. The
          contract that buys and burns $WELL has no withdrawal function, so what goes in only leaves as burned tokens.
        </p>
        <div className="burn">
          <div>
            <div className="label">$WELL buy-and-burn</div>
            <div className="burn-big">{deployment ? `${fmtUsdc(queue.usdc)} waiting` : "Starts at launch"}</div>
            <p>Collected fees are spent on $WELL and burned once its market opens.</p>
          </div>
          {tradeUrl && !pending ? (
            <a className="btn btn-gold" href={tradeUrl} target="_blank" rel="noreferrer">Trade $WELL ↗</a>
          ) : (
            <span className="soon-tag">$WELL launching on Elysium soon</span>
          )}
        </div>
      </div>
      <div className="ring">
        <svg viewBox="0 0 100 100" role="img" aria-label="70% of fees to depositors, 30% to $WELL buy-and-burn">
          <circle cx="50" cy="50" r="40" fill="none" stroke="var(--surface-2)" strokeWidth="14" />
          <circle cx="50" cy="50" r="40" fill="none" stroke="var(--sky)" strokeWidth="14" strokeDasharray={`${C * 0.7} ${C}`} transform="rotate(-90 50 50)" />
          <circle
            cx="50" cy="50" r="40" fill="none" stroke="var(--gold)" strokeWidth="14"
            strokeDasharray={`${C * 0.3} ${C}`} strokeDashoffset={-C * 0.7} transform="rotate(-90 50 50)"
          />
          <text x="50" y="49" textAnchor="middle" fill="var(--text)" fontFamily="var(--mono)" fontSize="13" fontWeight="600">70/30</text>
          <text x="50" y="61" textAnchor="middle" fill="var(--muted)" fontFamily="var(--body)" fontSize="6">enforced on-chain</text>
        </svg>
        <div className="legend">
          <div><i style={{ background: "var(--sky)" }} /><div><b>70%</b><span>compounds for depositors</span></div></div>
          <div><i style={{ background: "var(--gold)" }} /><div><b>30%</b><span>buys and burns $WELL</span></div></div>
          <div><i style={{ background: "var(--line-2)" }} /><div><b>48h</b><span>public delay on any change</span></div></div>
        </div>
      </div>
    </div>
  );
}
