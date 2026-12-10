import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../api/client';
import { ErrorMessage, Loading, StatusBadges } from '../components/ui';
import { formatDateTime, formatMoney } from '../lib/format';

export function OrdersPage({ email }: { email: string }) {
  const orders = useInfiniteQuery({
    queryKey: ['orders', email],
    queryFn: ({ pageParam }) => api.listOrders(email, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // Statuses change in the background (expiry, refunds); keep the list reasonably fresh.
    refetchInterval: 15_000,
  });

  const rows = orders.data?.pages.flatMap((p) => p.data) ?? [];

  return (
    <section>
      <div className="section-head">
        <h1>My orders</h1>
        <p className="muted">Newest first.</p>
      </div>
      {orders.isPending && <Loading />}
      {orders.isError && <ErrorMessage error={orders.error} onRetry={() => void orders.refetch()} />}
      {orders.isSuccess && rows.length === 0 && (
        <p className="muted">
          No orders yet. <Link to="/">Go shopping</Link>.
        </p>
      )}
      {rows.length > 0 && (
        <div className="card table-card">
          <table className="table">
            <thead>
              <tr>
                <th>Order</th>
                <th>Placed</th>
                <th className="num">Items</th>
                <th className="num">Total</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((o) => (
                <tr key={o.id}>
                  <td>
                    <Link to={`/orders/${o.id}`}>#{o.orderNumber}</Link>
                  </td>
                  <td>{formatDateTime(o.createdAt)}</td>
                  <td className="num">{o.itemCount}</td>
                  <td className="num">{formatMoney(o.totalMinor, o.currency)}</td>
                  <td>
                    <StatusBadges orderStatus={o.orderStatus} paymentStatus={o.paymentStatus} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {orders.hasNextPage && (
        <button type="button" className="btn" disabled={orders.isFetchingNextPage} onClick={() => void orders.fetchNextPage()}>
          {orders.isFetchingNextPage ? 'Loading…' : 'Load more'}
        </button>
      )}
    </section>
  );
}
