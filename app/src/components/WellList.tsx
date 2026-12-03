"use client";

import { catalog } from "@/lib/catalog";
import { useDeployment } from "@/lib/deployment";
import { WellCard } from "./WellCard";

export function WellList() {
  const { deployment } = useDeployment();
  const live = deployment ? Object.keys(deployment.wells) : [];
  const launch = catalog.launchWells.filter((t) => !live.includes(t));
  const upcoming = Object.keys(catalog.equityTokens).filter((t) => !live.includes(t) && !launch.includes(t));

  return (
    <>
      {live.length > 0 && (
        <div className="well-grid">
          {live.map((t) => (
            <WellCard key={t} ticker={t} name={deployment!.wells[t].name} well={deployment!.wells[t].well} />
          ))}
        </div>
      )}
      {launch.length > 0 && (
        <div className="well-grid">
          {launch.map((t) => (
            <WellCard key={t} ticker={t} name={catalog.equityTokens[t]?.name ?? t} />
          ))}
        </div>
      )}
      {live.length + launch.length + upcoming.length === 0 && (
        <div className="card notice">
          <h3>Wells are launching on Elysium soon</h3>
          <p>
            Tokenized stocks and stock price feeds have been announced for Elysium but are not live yet. Each Well opens
            once its stock token, price feed and Uniswap v4 pool are live, and appears here automatically.
          </p>
        </div>
      )}
      {upcoming.length > 0 && (
      <section className="section">
        <div className="section-head">
          <div>
            <h3 className="muted">Coming next</h3>
            <p>Opened once the stock&apos;s pool has enough depth and tracks its price feed.</p>
          </div>
        </div>
        <div className="well-grid">
          {upcoming.map((t) => (
            <WellCard key={t} ticker={t} name={catalog.equityTokens[t].name} soon />
          ))}
        </div>
      </section>
      )}
    </>
  );
}
