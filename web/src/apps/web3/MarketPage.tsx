import { useEffect, useState } from "react";
import { ApiError } from "../../lib/api";
import { fetchMarketPrices, fetchTrending, type CoinPrice, type TrendingCoin } from "../../lib/web3";
import { getIntegration, setIntegration } from "../../lib/integrations";
import { Card } from "../../ui/Card";
import { Button } from "../../ui/Button";
import { Input } from "../../ui/Field";
import { Icon } from "../../ui/Icon";

/** Web3's other mini-app, alongside the Flow-backed Treasury one
 * (see TreasuryPage.tsx): live crypto prices and trending coins via
 * CoinGecko. No wallet, no API key, no "Connect" step required -- it
 * works with a sensible default watchlist out of the box; editing the
 * watchlist is the only thing that touches Settings > Integrations. */
export function MarketPage() {
  const [prices, setPrices] = useState<Record<string, CoinPrice> | null>(null);
  const [trending, setTrending] = useState<TrendingCoin[]>([]);
  const [watchlistInput, setWatchlistInput] = useState("");
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function load() {
    fetchMarketPrices()
      .then(setPrices)
      .catch((err) => setError(err instanceof ApiError ? err.message : "Could not load prices"));
    fetchTrending()
      .then(setTrending)
      .catch(() => setTrending([]));
  }

  useEffect(load, []);

  // Prices are cached 5 minutes for every business; older than 10 means
  // CoinGecko was busy and these are the last good ones.
  const oldest = prices
    ? Math.min(...Object.values(prices).map((p) => p.last_updated_at ?? Infinity))
    : Infinity;
  const staleSince =
    Number.isFinite(oldest) && Date.now() / 1000 - oldest > 600
      ? new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(new Date(oldest * 1000))
      : null;

  async function openEditor() {
    setEditing(true);
    try {
      const cred = await getIntegration("coingecko");
      const watchlist = Array.isArray(cred.config.watchlist) ? (cred.config.watchlist as string[]) : [];
      setWatchlistInput(watchlist.join(", "));
    } catch {
      setWatchlistInput("");
    }
  }

  async function saveWatchlist() {
    const watchlist = watchlistInput
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await setIntegration("coingecko", { watchlist });
      setEditing(false);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save watchlist");
    }
  }

  return (
    <div className="page web3-flow">
      <div className="page-header">
        <div>
          <h1 className="page-title">Market</h1>
        </div>
        <Button size="sm" variant="secondary" onClick={openEditor}>
          Edit watchlist
        </Button>
      </div>

      {error ? <div className="error-banner" style={{ marginBottom: 16 }}>{error}</div> : null}

      {editing ? (
        <Card style={{ marginBottom: 16 }}>
          <div className="field-label" style={{ marginBottom: 8 }}>
            Coin ids, comma-separated (CoinGecko ids, for example bitcoin, ethereum, solana)
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <Input value={watchlistInput} onChange={(e) => setWatchlistInput(e.target.value)} style={{ flex: 1 }} />
            <Button size="sm" variant="primary" onClick={saveWatchlist}>
              Save
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </Card>
      ) : null}

      <Card style={{ marginBottom: 16 }}>
        <div className="field-label" style={{ marginBottom: 10 }}>
          <Icon name="trend-up" size={13} /> Watched prices
          {staleSince ? ` · prices from ${staleSince}` : null}
        </div>
        {!prices ? (
          <div className="spinner">Loading…</div>
        ) : Object.keys(prices).length === 0 ? (
          <div className="empty-state">No coins watched yet -- edit the watchlist above.</div>
        ) : (
          Object.entries(prices).map(([coin, price]) => (
            <div key={coin} className="flow-network-row">
              {price.image ? <img className="coin-logo" src={price.image} alt="" loading="lazy" /> : null}
              <span className="flow-network-name" style={price.name ? undefined : { textTransform: "capitalize" }}>
                {price.name ?? coin}
                {price.symbol ? <span className="flow-muted"> {price.symbol}</span> : null}
              </span>
              <span style={{ marginLeft: "auto", fontVariantNumeric: "tabular-nums" }}>
                ${price.usd.toLocaleString()}
                {price.usd_24h_change != null ? (
                  <span style={{ color: price.usd_24h_change >= 0 ? "var(--success)" : "var(--danger)", marginLeft: 8 }}>
                    {price.usd_24h_change >= 0 ? "+" : ""}
                    {price.usd_24h_change.toFixed(2)}%
                  </span>
                ) : null}
              </span>
            </div>
          ))
        )}
      </Card>

      <Card>
        <div className="field-label" style={{ marginBottom: 10 }}>
          Trending on CoinGecko
        </div>
        {trending.length === 0 ? (
          <div className="empty-state">Nothing to show right now.</div>
        ) : (
          trending.slice(0, 8).map((t) => {
            const change = t.item.data?.price_change_percentage_24h?.usd;
            return (
              <div key={t.item.id} className="flow-network-row">
                {t.item.small || t.item.thumb ? (
                  <img className="coin-logo" src={t.item.small || t.item.thumb} alt="" loading="lazy" />
                ) : null}
                <span className="flow-network-name">
                  {t.item.name}
                  {t.item.symbol ? <span className="flow-muted"> {t.item.symbol}</span> : null}
                </span>
                <span style={{ marginLeft: "auto", fontVariantNumeric: "tabular-nums" }}>
                  {t.item.data?.price !== undefined ? `$${t.item.data.price.toLocaleString(undefined, { maximumSignificantDigits: 6 })}` : null}
                  {change != null ? (
                    <span style={{ color: change >= 0 ? "var(--success)" : "var(--danger)", marginLeft: 8 }}>
                      {change >= 0 ? "+" : ""}
                      {change.toFixed(2)}%
                    </span>
                  ) : null}
                </span>
              </div>
            );
          })
        )}
      </Card>
    </div>
  );
}
