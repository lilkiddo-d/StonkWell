import Link from "next/link";

export default function NotFound() {
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Not found</div>
          <h1>Nothing in this Well</h1>
          <p className="muted">
            This page doesn&apos;t exist, or the Well it points to isn&apos;t live yet. Wells open on Elysium as stock tokens
            and their price feeds go live.
          </p>
          <div className="hero-cta">
            <Link href="/wells" className="btn btn-primary">See Wells</Link>
            <Link href="/" className="btn btn-ghost">Home</Link>
          </div>
        </div>
      </div>
    </div>
  );
}
