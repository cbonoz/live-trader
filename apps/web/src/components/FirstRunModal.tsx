import { ShieldAlert } from "lucide-react";
import { useWorkspace } from "../state/workspace";
import { Button, Modal } from "./ui";

export function FirstRunModal() {
  const ack = useWorkspace((s) => s.firstRunAck);
  const setAck = useWorkspace((s) => s.ackFirstRun);
  if (ack) return null;
  return (
    <Modal
      open
      onClose={() => setAck()}
      hideClose
      title="Before you use LiveTrader"
      subtitle="Personal educational / research tool · one local owner"
      width="max-w-lg"
      footer={
        <div className="flex justify-end">
          <Button variant="primary" onClick={() => setAck()} data-testid="first-run-ack">
            I understand
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3 text-xs leading-relaxed text-text/90" data-testid="first-run-modal">
        <div className="flex items-start gap-2 rounded border border-warning/40 bg-warning/10 p-3 text-warning">
          <ShieldAlert size={18} className="mt-0.5 shrink-0" />
          <p>Please read and acknowledge these disclosures. You can revisit them any time in Settings → About & Disclosures.</p>
        </div>
        <ul className="list-disc space-y-1.5 pl-4 text-muted">
          <li>
            <span className="text-text">This is a personal educational/research tool</span>, not a brokerage, advisor, or recommendation engine. It is not affiliated with TradingView, any exchange, or the Reddit author whose post inspired the brief.
          </li>
          <li>
            <span className="text-text">Data may be delayed, single-venue, incomplete, or simulated.</span> Demo Mode uses seeded simulated prices on a virtual clock. Alpaca Basic is real-time <span className="text-text">IEX only</span> (one venue, not consolidated NBBO); it is labeled precisely. Market-closed, stale, and delayed states are shown explicitly — never disguised as live.
          </li>
          <li>
            <span className="text-text">Forecasts are uncertain.</span> Probabilistic estimates from finalized bars can be wrong; the model may abstain. The transparent baseline is always labeled, performance is graded out-of-sample, and Track record & model card shows metrics plus limitations. Nothing guarantees returns.
          </li>
          <li>
            <span className="text-text">Analysis only — no orders or accounts.</span> This app has no broker connection, no order placement, and no trading simulation. Charts, indicators, forecasts, alerts, and what-if replay are research and educational tools; you act on them elsewhere at your own discretion and risk.
          </li>
          <li>
            <span className="text-text">Replay and what-if use historical data with hindsight.</span> They are teaching/research tools, not a track record. Point-in-time forecasts are only those stored when produced live (Demo Mode generates causal walk-forward baseline artifacts and says so).
          </li>
          <li>
            <span className="text-text">Past or simulated results do not predict future results.</span> Alerts are observations, never auto-orders. Vendor data is licensed for your own personal use and must not be redistributed.
          </li>
        </ul>
        <p className="text-[11px] text-muted">By continuing you acknowledge that you understand these limitations. Not investment advice.</p>
      </div>
    </Modal>
  );
}
