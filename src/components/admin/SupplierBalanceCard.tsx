import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import {
  fetchAdminSupplierBalance,
  type AdminSupplierBalanceResult,
} from '../../lib/adminFulfillment';

type BalanceSnapshot = Extract<
  AdminSupplierBalanceResult, { ok: true }
>;

function formatAmount(value: number, currency: string) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
  }).format(value);
}

export default function SupplierBalanceCard() {
  const [snapshot, setSnapshot] =
    useState<BalanceSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const mounted = useRef(false);
  const inFlight = useRef(false);

  async function refresh() {
    if (inFlight.current) return;

    inFlight.current = true;
    setLoading(true);

    try {
      const result = await fetchAdminSupplierBalance();

      if (!mounted.current) return;

      if (
        !result.ok ||
        result.supplier !== 'dtone' ||
        !['preproduction', 'production'].includes(
          result.environment
        ) ||
        !Number.isFinite(Date.parse(result.retrieved_at)) ||
        !Array.isArray(result.balances) ||
        result.balances.length === 0 ||
        !result.balances.every(row =>
          row &&
          Number.isSafeInteger(row.id) &&
          /^[A-Z]{3}$/.test(row.unit) &&
          [row.available, row.holding, row.credit_limit]
            .every(Number.isFinite)
        )
      ) {
        setUnavailable(true);
        return;
      }

      setSnapshot(result);
      setUnavailable(false);
    } catch {
      if (mounted.current) setUnavailable(true);
    } finally {
      inFlight.current = false;
      if (mounted.current) setLoading(false);
    }
  }

  useEffect(() => {
    mounted.current = true;
    void refresh();

    return () => {
      mounted.current = false;
    };
  }, []);

  return (
    <View style={{
      borderWidth: 1,
      borderColor: '#d1d5db',
      borderRadius: 12,
      padding: 16,
      gap: 12,
      marginBottom: 12,
      backgroundColor: '#ffffff',
    }}>
      <View style={{
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 10,
      }}>
        <Text style={{
          fontSize: 16,
          fontWeight: '700',
          color: '#111827',
        }}>
          DT One supplier balance
        </Text>

        <Pressable
          accessibilityRole="button"
          disabled={loading}
          onPress={() => void refresh()}
          style={{
            paddingHorizontal: 14,
            paddingVertical: 8,
            borderWidth: 1,
            borderColor: '#d1d5db',
            borderRadius: 8,
            opacity: loading ? 0.5 : 1,
          }}
        >
          <Text style={{ color: '#111827', fontWeight: '600' }}>
            {loading ? 'Refreshing...' : 'Refresh'}
          </Text>
        </Pressable>
      </View>

      {loading && <ActivityIndicator />}

      {unavailable && (
        <Text style={{ color: '#b45309', fontWeight: '600' }}>
          Supplier balance unavailable.
          {snapshot ? ' Showing last successful retrieval.' : ''}
        </Text>
      )}

      {snapshot && (
        <>
          <Text style={{
            color: snapshot.environment === 'production'
              ? '#166534' : '#92400e',
            fontWeight: '600',
          }}>
            {snapshot.environment === 'production'
              ? 'Production'
              : 'Preproduction — test funds'}
          </Text>

          {snapshot.balances.map(balance => (
            <View key={balance.id} style={{
              borderWidth: 1,
              borderColor: '#e5e7eb',
              borderRadius: 10,
              padding: 14,
              gap: 8,
            }}>
              <Text style={{ color: '#6b7280' }}>
                Available balance · {balance.unit}
              </Text>

              <Text style={{
                fontSize: 28,
                fontWeight: '700',
                color: '#111827',
              }}>
                {formatAmount(balance.available, balance.unit)}
              </Text>

              <View style={{
                flexDirection: 'row',
                flexWrap: 'wrap',
                gap: 24,
              }}>
                <View>
                  <Text style={{ color: '#6b7280' }}>
                    Holding balance
                  </Text>
                  <Text style={{ color: '#111827', fontWeight: '600' }}>
                    {formatAmount(balance.holding, balance.unit)}
                  </Text>
                </View>

                <View>
                  <Text style={{ color: '#6b7280' }}>
                    Credit limit
                  </Text>
                  <Text style={{ color: '#111827', fontWeight: '600' }}>
                    {formatAmount(balance.credit_limit, balance.unit)}
                  </Text>
                </View>
              </View>
            </View>
          ))}

          <Text style={{ color: '#6b7280', fontSize: 12 }}>
            Last successful retrieval:{' '}
            {new Date(snapshot.retrieved_at).toLocaleString()}
          </Text>
        </>
      )}

      <Text style={{ color: '#6b7280', fontSize: 12 }}>
        Read-only supplier funds. Separate from customer wallet balances.
      </Text>
    </View>
  );
}
