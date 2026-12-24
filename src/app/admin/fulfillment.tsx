import { useEffect, useMemo, useState } from 'react';
import AdminNavigation, { type AdminSection } from '@/components/admin/AdminNavigation';
import ConsumerRefundOperations from '@/components/admin/ConsumerRefundOperations';
import CommercialOperations from '@/components/admin/CommercialOperations';
import CommercialPricing from '@/components/admin/CommercialPricing';
import CommunityOperations from '@/components/admin/CommunityOperations';
import {
  ActivityIndicator,
  useWindowDimensions,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { Colors, Radius, Spacing } from '@/constants/theme';
import {
  canReconcileExistingStripeRefund,
  canRunAdminCheckStatus,
  canRunAdminDryRun,
  canRunAdminLiveManual,
  fetchAdminFulfillmentLogs,
  fetchAdminFulfillmentOrders,
  formatPaymentStatusLabel,
  formatRecordedRefundAmount,
  getReconcileRefundMessage,
  getRefundDisplayLabel,
  getUnsafeFulfillmentBlockReason,
  hasRecordedRefund,
  isReconcileRefundSuccess,
  isRefundInformationAvailable,
  runAdminFulfillmentAction,
  runAdminRefundReconcile,
  validateStripeRefundIdInput,
  type AdminFulfillmentAction,
  type AdminFulfillmentActionResult,
  type AdminFulfillmentLogRecord,
  type AdminFulfillmentOrderRecord,
  type AdminRefundReconcileResult,
} from '@/lib/adminFulfillment';

type FilterKey = 'needs_review' | 'pending_supplier' | 'completed' | 'failed' | 'all';
type ManualAction = Exclude<AdminFulfillmentAction, 'list'>;
type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger';
type PendingModal =
  | { kind: 'live_manual'; order: AdminFulfillmentOrderRecord }
  | { kind: 'reconcile_refund'; order: AdminFulfillmentOrderRecord };

const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: 'needs_review', label: 'Needs Review' },
  { key: 'pending_supplier', label: 'Pending Supplier' },
  { key: 'completed', label: 'Completed' },
  { key: 'failed', label: 'Failed' },
  { key: 'all', label: 'All' },
];

const RECONCILE_NOTICE = 'This records an existing Stripe refund. It does not issue a new refund.';

export default function AdminFulfillmentScreen() {
  const { width } = useWindowDimensions();
  const compact = width < 900;
  const [activeSection, setActiveSection] =
    useState<AdminSection>('overview');
  const [orders, setOrders] = useState<AdminFulfillmentOrderRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [inspectedOrderId, setInspectedOrderId] =
    useState<string | null>(null);
  const [resultOrderId, setResultOrderId] =
    useState<string | null>(null);
  const compactConsumerTable = width < 1100;
  const [consumerSearch, setConsumerSearch] = useState('');
  const [activeFilter, setActiveFilter] = useState<FilterKey>('needs_review');
  const [pageError, setPageError] = useState<string | null>(null);
  const [pageMessage, setPageMessage] = useState<string | null>(null);
  const [lastResultLabel, setLastResultLabel] = useState<string>('Latest response');
  const [lastResult, setLastResult] = useState<AdminFulfillmentActionResult | AdminRefundReconcileResult | null>(null);
  const [recentActions, setRecentActions] = useState<AdminFulfillmentLogRecord[]>([]);
  const [recentActionsLoading, setRecentActionsLoading] = useState(true);
  const [recentActionsError, setRecentActionsError] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [pendingModal, setPendingModal] = useState<PendingModal | null>(null);
  const [confirmationValue, setConfirmationValue] = useState('');
  const [reprocessingReason, setReprocessingReason] = useState('');
  const [stripeRefundIdInput, setStripeRefundIdInput] = useState('');
  const [reconcileFieldError, setReconcileFieldError] = useState<string | null>(null);

  useEffect(() => {
    void loadDashboardData();
  }, []);

  const visibleOrders = useMemo(() => {
    const query = consumerSearch.trim().toLowerCase();
    const filtered = orders.filter((order) =>
      matchesFilter(order, activeFilter) &&
      (!query || [
        order.id,
        order.recipientPhone,
        order.productName,
        order.carrier,
        order.status,
        order.paymentStatus,
        order.supplierStatus,
        order.supplierReference,
      ].some(value =>
        String(value ?? '').toLowerCase().includes(query)
      ))
    );

    if (activeFilter !== 'needs_review') {
      return filtered;
    }

    return [...filtered].sort(compareNeedsReviewOrders);
  }, [orders, activeFilter, consumerSearch]);

  async function loadDashboardData(nextMode: 'initial' | 'refresh' = 'initial') {
    if (nextMode === 'initial') {
      setLoading(true);
      setRecentActionsLoading(true);
    } else {
      setRefreshing(true);
      setRecentActionsLoading(true);
    }

    const [ordersResult, logsResult] = await Promise.allSettled([
      fetchAdminFulfillmentOrders(),
      fetchAdminFulfillmentLogs(),
    ]);

    if (ordersResult.status === 'fulfilled' && ordersResult.value.ok) {
      setOrders(ordersResult.value.orders);
      setPageError(null);
      setPageMessage(ordersResult.value.message);
    } else if (ordersResult.status === 'fulfilled') {
      setOrders([]);
      setPageMessage(null);
      setPageError(ordersResult.value.message);
    } else {
      setOrders([]);
      setPageMessage(null);
      setPageError('Admin fulfillment orders could not be loaded.');
    }

    if (logsResult.status === 'fulfilled' && logsResult.value.ok) {
      setRecentActions(logsResult.value.logs);
      setRecentActionsError(null);
    } else if (logsResult.status === 'fulfilled') {
      setRecentActionsError(logsResult.value.message);
    } else {
      setRecentActionsError('Recent actions could not be loaded.');
    }

    setLoading(false);
    setRefreshing(false);
    setRecentActionsLoading(false);
  }

  function closePendingModal() {
    if (actionLoading) {
      return;
    }
    setPendingModal(null);
    setConfirmationValue('');
    setStripeRefundIdInput('');
    setReconcileFieldError(null);
  }

  async function handleAction(action: ManualAction, order: AdminFulfillmentOrderRecord) {
    if (!isActionAllowed(action, order)) {
      setPageError(getActionBlockReason(action, order));
      return;
    }

    if (action === 'live_manual') {
      setReprocessingReason('');
      setPendingModal({ kind: 'live_manual', order });
      setConfirmationValue('');
      return;
    }

    await runAction(action, order);
  }

  function openReconcileModal(order: AdminFulfillmentOrderRecord) {
    if (!canReconcileExistingStripeRefund(order)) {
      setPageError('Reconcile Stripe Refund is only available for paid or partially refunded orders.');
      return;
    }
    setPendingModal({ kind: 'reconcile_refund', order });
    setStripeRefundIdInput('');
    setReconcileFieldError(null);
  }

  async function runAction(
    action: ManualAction,
    order: AdminFulfillmentOrderRecord,
    reason?: string,
  ) {
    setActionLoading(true);
    setPageError(null);
    setResultOrderId(order.id);
    setLastResult(null);
    setLastResultLabel(`${actionLabel(action)} - ${shortOrderId(order.id)}`);

    try {
      const response = await runAdminFulfillmentAction(action, order.id, reason);
      setLastResult(response);
      if (isSuccessResponse(response)) {
        setPageMessage(getResponseMessage(response) ?? `${actionLabel(action)} finished.`);
      } else {
        setPageError(getResponseMessage(response) ?? 'Action failed.');
      }
      await loadDashboardData('refresh');
    } catch {
      setPageError('Action failed.');
    } finally {
      setActionLoading(false);
      setPendingModal(null);
      setConfirmationValue('');
    }
  }

  async function confirmReconcileRefund(order: AdminFulfillmentOrderRecord) {
    const validated = validateStripeRefundIdInput(stripeRefundIdInput);
    if (!validated.ok) {
      setReconcileFieldError(validated.message);
      return;
    }

    setActionLoading(true);
    setPageError(null);
    setReconcileFieldError(null);
    setResultOrderId(order.id);
    setLastResult(null);
    setLastResultLabel(`Reconcile Stripe Refund - ${shortOrderId(order.id)}`);

    try {
      const response = await runAdminRefundReconcile(order.id, validated.stripeRefundId);
      setLastResult(response);
      if (isReconcileRefundSuccess(response)) {
        setPageMessage(
          getReconcileRefundMessage(response) ?? 'Stripe refund recorded. No new refund was issued.'
        );
        setPendingModal(null);
        setStripeRefundIdInput('');
        await loadDashboardData('refresh');
      } else {
        setPageError(getResponseMessage(response) ?? 'Refund reconciliation failed.');
        setReconcileFieldError(getResponseMessage(response) ?? 'Refund reconciliation failed.');
      }
    } catch {
      setPageError('Refund reconciliation failed.');
      setReconcileFieldError('Refund reconciliation failed.');
    } finally {
      setActionLoading(false);
    }
  }

  const pendingOrder = pendingModal?.order ?? null;
  const confirmationMatches = !!pendingOrder && matchesConfirmation(confirmationValue, pendingOrder.id);
  const liveManualAllowed = pendingOrder ? isActionAllowed('live_manual', pendingOrder) : false;
  const requiresRecoveryReason =
    pendingOrder !== null &&
    isConsumerRecovery(pendingOrder);

  const recoveryReasonValid =
    !requiresRecoveryReason ||
    (reprocessingReason.trim().length >= 5 &&
      reprocessingReason.trim().length <= 500);

  const refundIdValidation = validateStripeRefundIdInput(stripeRefundIdInput);
  const reconcileConfirmEnabled =
    pendingModal?.kind === 'reconcile_refund' && refundIdValidation.ok && !actionLoading;

  return (
    <View style={styles.page}>
      <View style={{
        flex: 1,
        flexDirection: compact ? 'column' : 'row',
      }}>
        <AdminNavigation
          active={activeSection}
          onChange={setActiveSection}
          compact={compact}
          disabled={actionLoading || pendingModal !== null}
        />
        <ScrollView
          style={{ flex: 1, minWidth: 0 }}
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
        >
        {activeSection === 'consumer' && (
          <>
        <View style={styles.consumerHeading}>
          <Text style={styles.consumerTitle}>Consumer Operations</Text>
          <Pressable
            accessibilityRole="button"
            disabled={loading || refreshing || actionLoading}
            onPress={() => void loadDashboardData('refresh')}
            style={styles.refreshButton}>
            {refreshing
              ? <ActivityIndicator color={Colors.light.primary} />
              : <Text style={styles.refreshText}>Refresh</Text>}
          </Pressable>
        </View>

        <View style={styles.consumerMetrics}>
          {[
            { label: 'Recent orders', value: orders.length },
            { label: 'Completed', value: orders.filter(
              order => matchesFilter(order, 'completed')).length },
            { label: 'Pending supplier', value: orders.filter(
              order => matchesFilter(order, 'pending_supplier')).length },
            { label: 'Failed', value: orders.filter(
              order => matchesFilter(order, 'failed')).length },
          ].map(metric => (
            <View key={metric.label} style={styles.consumerMetric}>
              <Text style={styles.noticeText}>{metric.label}</Text>
              <Text style={styles.consumerMetricValue}>
                {loading || pageError ? '—' : metric.value}
              </Text>
            </View>
          ))}
        </View>

        <View style={styles.consumerToolbar}>
          <TextInput
            accessibilityLabel="Search recent orders"
            placeholder="Search orders..."
            value={consumerSearch}
            onChangeText={setConsumerSearch}
            style={styles.consumerSearch}
          />
          {[...FILTERS].sort((a, b) =>
            Number(b.key === 'all') - Number(a.key === 'all')
          ).map(filter => (
            <FilterChip
              key={filter.key}
              label={filter.label}
              selected={activeFilter === filter.key}
              onPress={() => setActiveFilter(filter.key)}
            />
          ))}
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setConsumerSearch('');
              setActiveFilter('all');
            }}>
            <Text style={styles.refreshText}>Reset</Text>
          </Pressable>
        </View>

        {!loading && !pageError && (
          <Text style={styles.noticeText}>
            Showing {visibleOrders.length} of {orders.length} loaded orders
          </Text>
        )}

        {loading ? (
          <View style={styles.noticeCard}>
            <ActivityIndicator color={Colors.light.primary} />
            <Text style={styles.noticeText}>Loading recent top-up orders...</Text>
          </View>
        ) : null}

        {pageError ? (
          <View style={[styles.noticeCard, styles.errorCard]}>
            <Text style={styles.noticeTitle}>Admin Error</Text>
            <Text style={styles.noticeText}>{pageError}</Text>
          </View>
        ) : null}

        {!loading && !pageError ? (
          <>
            {visibleOrders.length === 0 ? (
              <View style={styles.noticeCard}>
                <Text style={styles.noticeTitle}>No matching orders</Text>
                <Text style={styles.noticeText}>Try another filter or refresh to load newer activity.</Text>
              </View>
            ) : null}

            <View style={styles.orderList}>
              {!compactConsumerTable && visibleOrders.length > 0 && (
                <View style={styles.consumerTableHeader}>
                  {[
                    ['Date', 1.2],
                    ['Recipient', 1.2],
                    ['Product', 1.6],
                    ['Amount', 0.8],
                    ['Status', 1.2],
                  ].map(([heading, flex]) => (
                    <Text key={String(heading)}
                      style={[styles.consumerColumnHeading, {
                        flex: Number(flex),
                        textAlign: heading === 'Amount' ? 'right' : 'left',
                      }]}>
                      {heading}
                    </Text>
                  ))}
                  <View style={{ width: 24 }} />
                </View>
              )}
              {visibleOrders.map((order) => (
                <View key={order.id}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Inspect order ${order.id}`}
                    accessibilityState={{
                      expanded: inspectedOrderId === order.id,
                      disabled: actionLoading || pendingModal !== null,
                    }}
                    disabled={actionLoading || pendingModal !== null}
                    onPress={() => setInspectedOrderId(
                      inspectedOrderId === order.id ? null : order.id
                    )}
                    style={[
                      styles.consumerTableRow,
                      compactConsumerTable && styles.consumerTableRowCompact,
                      inspectedOrderId === order.id && {
                        backgroundColor: Colors.light.primarySoft,
                      },
                    ]}>
                    <Text style={[styles.consumerCell, {
                      flex: compactConsumerTable ? undefined : 1.2,
                    }]}>
                      {formatCreatedAt(order.createdAt)}
                    </Text>
                    <Text style={[styles.consumerCell, {
                      flex: compactConsumerTable ? undefined : 1.2,
                    }]}>
                      {order.recipientPhone}
                    </Text>
                    <Text style={[styles.consumerCell, {
                      flex: compactConsumerTable ? undefined : 1.6,
                    }]}>
                      {order.productName}
                    </Text>
                    <Text style={[styles.consumerCell, {
                      flex: compactConsumerTable ? undefined : 0.8,
                      textAlign: compactConsumerTable ? 'left' : 'right',
                      fontWeight: '600',
                    }]}>
                      {formatMoney(order.totalUsd)}
                    </Text>
                    <View style={{
                      flex: compactConsumerTable ? undefined : 1.2,
                      alignItems: 'flex-start',
                    }}>
                      <StatusBadge
                        label={formatOrderStatusLabel(order.status)}
                        tone={statusTone(order.status)}
                      />
                    </View>
                    <Text style={styles.consumerChevron}>
                      {inspectedOrderId === order.id ? '⌄' : '›'}
                    </Text>
                  </Pressable>
                  {inspectedOrderId === order.id && (
                    <View style={styles.orderCard}>
                  <View style={styles.orderHeader}>
                    <View style={styles.orderHeaderText}>
                      <Text style={styles.orderCreatedAt}>{formatCreatedAt(order.createdAt)}</Text>
                      <Text style={styles.orderId}>{shortOrderId(order.id)}</Text>
                    </View>
                    <View style={styles.orderHeaderBadges}>
                      <StatusBadge label={order.status} tone={statusTone(order.status)} />
                      <StatusBadge {...getSupplierBadge(order)} />
                      {!isRefundInformationAvailable(order) ? (
                        <StatusBadge label="Refund info unavailable" tone="warning" />
                      ) : hasRecordedRefund(order) ? (
                        <StatusBadge
                          label={getRefundDisplayLabel(order)}
                          tone="warning"
                        />
                      ) : null}
                    </View>
                  </View>

                  <View style={styles.detailGrid}>
                    <Detail label="Carrier" value={order.carrier} />
                    <Detail label="Product" value={order.productName} />
                    <Detail label="Phone" value={order.recipientPhone} />
                    <Detail label="Original payment" value={formatMoney(order.totalUsd)} />
                    <Detail label="Payment status" value={formatPaymentStatusLabel(order)} />
                    <Detail label="Recorded refund" value={formatRecordedRefundAmount(order)} />
                    <Detail label="Supplier status" value={getSupplierBadge(order).label} />
                    <Detail label="Supplier ref" value={order.supplierReference ?? '-'} mono />
                    {order.refundConflict ? (
                      <Detail label="Refund conflict" value={order.refundConflict} />
                    ) : null}
                  </View>

                  <View style={styles.actionRow}>
                    <ActionButton
                      label="Dry Run"
                      disabled={!isActionAllowed('dry_run', order) || actionLoading}
                      onPress={() => void handleAction('dry_run', order)}
                      tone="neutral"
                    />
                    <ActionButton
                      label={isConsumerRecovery(order)
                        ? 'Reprocess transaction'
                        : 'Fulfill transaction'}
                      disabled={!isActionAllowed('live_manual', order) || actionLoading}
                      onPress={() => void handleAction('live_manual', order)}
                      tone="primary"
                    />
                    <ActionButton
                      label="Check status & reconcile"
                      disabled={!isActionAllowed('check_status', order) || actionLoading}
                      onPress={() => void handleAction('check_status', order)}
                      tone="neutral"
                    />
                    {canReconcileExistingStripeRefund(order) ? (
                      <ActionButton
                        label="Reconcile Stripe Refund"
                        disabled={actionLoading}
                        onPress={() => openReconcileModal(order)}
                        tone="neutral"
                      />
                    ) : null}
                  </View>

                  <ConsumerRefundOperations
                      key={order.id}
                      order={order}
                      disabled={actionLoading}
                      onRefresh={() => loadDashboardData('refresh')}
                    />

                    <Text style={styles.hintText}>{getSupplierHelperLine(order)}</Text>
                  {getUnsafeFulfillmentBlockReason(order) ? (
                    <Text style={styles.hintTextSecondary}>{getUnsafeFulfillmentBlockReason(order)}</Text>
                  ) : !isActionAllowed('live_manual', order) ? (
                    <Text style={styles.hintTextSecondary}>{getActionBlockReason('live_manual', order)}</Text>
                  ) : null}
                    </View>
                  )}
                </View>
              ))}
            </View>
          </>
        ) : null}

        {inspectedOrderId !== null &&
          resultOrderId === inspectedOrderId &&
          (lastResult !== null || actionLoading) && (
        <View style={styles.resultCard}>
          <View style={styles.resultHeader}>
            <View>
              <Text style={styles.sectionTitle}>Result panel</Text>
              <Text style={styles.resultSubtitle}>{lastResultLabel}</Text>
            </View>
            {actionLoading ? <ActivityIndicator color={Colors.light.primary} /> : null}
          </View>
          {pageMessage ? <Text style={styles.successText}>{pageMessage}</Text> : null}
          {lastResult ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <Text selectable style={styles.jsonText}>
                {JSON.stringify(lastResult, null, 2)}
              </Text>
            </ScrollView>
          ) : (
            <Text style={styles.noticeText}>Run an action to inspect the returned JSON here.</Text>
          )}
        </View>
        )}

          </>
        )}

        {activeSection === 'audit' && (
        <View style={styles.recentActionsCard}>
          <View style={styles.resultHeader}>
            <View>
              <Text style={styles.sectionTitle}>Recent Actions</Text>
              <Text style={styles.resultSubtitle}>Latest 20 audit rows</Text>
            </View>
            {recentActionsLoading ? <ActivityIndicator color={Colors.light.primary} /> : null}
          </View>
          {recentActionsError ? <Text style={styles.hintTextSecondary}>{recentActionsError}</Text> : null}
          {recentActions.length === 0 && !recentActionsLoading ? (
            <Text style={styles.noticeText}>No audit rows yet.</Text>
          ) : null}
          <View style={styles.recentActionsList}>
            {recentActions.map((log) => (
              <View key={log.id} style={styles.recentActionItem}>
                <View style={styles.recentActionTopRow}>
                  <Text style={styles.recentActionTime}>{formatCreatedAt(log.createdAt)}</Text>
                  <StatusBadge label={log.ok === false ? 'Failed' : 'Ok'} tone={log.ok === false ? 'danger' : 'success'} />
                </View>
                <Text style={styles.recentActionMeta}>
                  {log.adminEmail ?? 'Unknown admin'} · {log.action} · {shortOrderId(log.targetId)}
                </Text>
                <Text style={styles.recentActionMeta}>
                  {formatAuditStatus(log.orderStatusBefore, log.supplierStatusBefore)} →{' '}
                  {formatAuditStatus(log.orderStatusAfter, log.supplierStatusAfter)}
                </Text>
                {log.responseMessage ? <Text style={styles.recentActionMessage}>{log.responseMessage}</Text> : null}
              </View>
            ))}
          </View>
        </View>
        )}

        {activeSection === 'overview' && (
          <View style={{ gap: 12 }}>
            <Text style={styles.title}>Boulio Overview</Text>
            <Text style={styles.subtitle}>
              Consumer and commercial operations
            </Text>

            <View style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 12,
            }}>
              <Text style={styles.sectionTitle}>
                Consumer operations
              </Text>
              <Pressable
                accessibilityRole="button"
                disabled={loading || refreshing || actionLoading}
                onPress={() => void loadDashboardData('refresh')}
                style={styles.refreshButton}
              >
                <Text style={styles.refreshText}>
                  {refreshing ? 'Refreshing...' : 'Refresh consumer'}
                </Text>
              </Pressable>
            </View>

            <Text style={styles.subtitle}>
              Based on recent loaded orders
            </Text>

            {loading ? (
              <ActivityIndicator color={Colors.light.primary} />
            ) : pageError ? (
              <Text style={styles.hintTextSecondary}>
                Consumer metrics unavailable. {pageError}
              </Text>
            ) : (
              <View style={{
                flexDirection: 'row',
                flexWrap: 'wrap',
                gap: 12,
              }}>
                {[
                  {
                    label: 'Recent orders',
                    value: orders.length,
                  },
                  {
                    label: 'Completed orders',
                    value: orders.filter(order =>
                      matchesFilter(order, 'completed')).length,
                  },
                  {
                    label: 'Failed orders',
                    value: orders.filter(order =>
                      matchesFilter(order, 'failed')).length,
                  },
                  {
                    label: 'Needs review',
                    value: orders.filter(order =>
                      matchesFilter(order, 'needs_review')).length,
                  },
                  {
                    label: 'Pending supplier',
                    value: orders.filter(order =>
                      matchesFilter(order, 'pending_supplier')).length,
                  },
                  {
                    label: 'Recent order value',
                    value: formatMoney(orders.reduce(
                      (total, order) => total + order.totalUsd, 0
                    )),
                  },
                ].map(metric => (
                  <View key={metric.label} style={{
                    flexGrow: 1,
                    flexBasis: 180,
                    minWidth: 0,
                    borderWidth: 1,
                    borderColor: Colors.light.border,
                    borderRadius: 12,
                    backgroundColor: '#FFFFFF',
                    padding: 18,
                    gap: 10,
                  }}>
                    <Text style={{
                      color: Colors.light.textSecondary,
                      fontSize: 13,
                    }}>
                      {metric.label}
                    </Text>
                    <Text style={{
                      color: Colors.light.text,
                      fontSize: 28,
                      fontWeight: '700',
                    }}>
                      {metric.value}
                    </Text>
                  </View>
                ))}
              </View>
            )}
          </View>
        )}

        {(activeSection === 'overview' ||
          activeSection === 'commercial' ||
          activeSection === 'finance' ||
          activeSection === 'system') && (
          <CommercialOperations section={activeSection} />
        )}

        {activeSection === 'pricing' && (
          <CommercialPricing />
        )}

        {activeSection === 'community' && (
          <CommunityOperations />
        )}
        </ScrollView>
      </View>

      <Modal
        visible={pendingModal?.kind === 'live_manual'}
        transparent
        animationType="fade"
        onRequestClose={closePendingModal}>
        <Pressable style={styles.modalBackdrop} onPress={closePendingModal}>
          <Pressable
            tabIndex={-1}
            style={styles.modalCard}
            onPress={(event) => {
              event.stopPropagation();
            }}>
            <Text style={styles.modalTitle}>
              {requiresRecoveryReason
                ? 'Reprocess transaction'
                : 'Fulfill transaction'}
            </Text>
            <Text style={styles.modalSubtitle}>
              {requiresRecoveryReason
                ? 'A fresh supplier check must authorize another attempt. No additional customer payment will be collected.'
                : 'Confirm the order before creating the DT One transaction.'}
            </Text>

            {pendingOrder ? (
              <View style={styles.confirmSummary}>
                <Detail label="Carrier" value={pendingOrder.carrier} />
                <Detail label="Product" value={pendingOrder.productName} />
                <Detail label="Phone" value={pendingOrder.recipientPhone} />
                <Detail label="Amount" value={formatMoney(pendingOrder.totalUsd)} />
                <Detail label="Order id" value={pendingOrder.id} mono />
              </View>
            ) : null}

            <Text style={styles.confirmLabel}>
              Type {pendingOrder ? shortOrderId(pendingOrder.id) : 'the order id'} or the full order id to continue.
            </Text>
            <TextInput
              autoCapitalize="none"
              autoCorrect={false}
              editable={!actionLoading}
              placeholder={pendingOrder ? shortOrderId(pendingOrder.id) : 'Order id'}
              placeholderTextColor={Colors.light.textTertiary}
              selectionColor={Colors.light.primary}
              style={styles.confirmInput}
              value={confirmationValue}
              onChangeText={setConfirmationValue}
            />

            {requiresRecoveryReason && (
              <>
                <Text style={styles.confirmLabel}>
                  Reprocessing reason (5–500 characters)
                </Text>
                <TextInput
                  multiline
                  maxLength={500}
                  editable={!actionLoading}
                  placeholder="Explain why another attempt is required"
                  placeholderTextColor={Colors.light.textTertiary}
                  style={[styles.confirmInput, { minHeight: 80, textAlignVertical: 'top' }]}
                  value={reprocessingReason}
                  onChangeText={setReprocessingReason}
                />
              </>
            )}

            <View style={styles.modalActions}>
              <Pressable
                accessibilityRole="button"
                disabled={actionLoading}
                onPress={closePendingModal}
                style={({ pressed }) => [styles.secondaryButton, pressed && !actionLoading && styles.secondaryButtonPressed]}>
                <Text style={styles.secondaryButtonText}>Cancel</Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                disabled={actionLoading || !confirmationMatches || !liveManualAllowed || !recoveryReasonValid}
                onPress={() => {
                  if (pendingOrder && confirmationMatches && liveManualAllowed && recoveryReasonValid) {
                    void runAction(
                      'live_manual',
                      pendingOrder,
                      requiresRecoveryReason
                        ? reprocessingReason.trim()
                        : undefined,
                    );
                  }
                }}
                style={({ pressed }) => [
                  styles.primaryButton,
                  (actionLoading || !confirmationMatches || !liveManualAllowed || !recoveryReasonValid) && styles.primaryButtonDisabled,
                  pressed && !actionLoading && confirmationMatches && liveManualAllowed && recoveryReasonValid && styles.primaryButtonPressed,
                ]}>
                {actionLoading ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <Text style={styles.primaryButtonText}>
                    {requiresRecoveryReason
                      ? 'Confirm reprocessing'
                      : 'Confirm fulfillment'}
                  </Text>
                )}
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      <Modal
        visible={pendingModal?.kind === 'reconcile_refund'}
        transparent
        animationType="fade"
        onRequestClose={closePendingModal}>
        <Pressable style={styles.modalBackdrop} onPress={closePendingModal}>
          <Pressable
            tabIndex={-1}
            style={styles.modalCard}
            onPress={(event) => {
              event.stopPropagation();
            }}>
            <Text style={styles.modalTitle}>Reconcile Stripe Refund</Text>
            <View style={styles.reconcileNotice}>
              <Text style={styles.reconcileNoticeText}>{RECONCILE_NOTICE}</Text>
            </View>

            {pendingOrder ? (
              <View style={styles.confirmSummary}>
                <Detail label="Order ID" value={pendingOrder.id} mono />
                <Detail label="Original payment amount" value={formatMoney(pendingOrder.totalUsd)} />
                <Detail label="Current payment status" value={formatPaymentStatusLabel(pendingOrder)} />
                <Detail label="Recorded refund amount" value={formatRecordedRefundAmount(pendingOrder)} />
              </View>
            ) : null}

            <Text style={styles.confirmLabel}>Stripe refund ID</Text>
            <TextInput
              autoCapitalize="none"
              autoCorrect={false}
              editable={!actionLoading}
              placeholder="re_..."
              placeholderTextColor={Colors.light.textTertiary}
              selectionColor={Colors.light.primary}
              style={styles.confirmInput}
              value={stripeRefundIdInput}
              onChangeText={(value) => {
                setStripeRefundIdInput(value);
                setReconcileFieldError(null);
              }}
            />
            {reconcileFieldError ? <Text style={styles.fieldErrorText}>{reconcileFieldError}</Text> : null}
            {!refundIdValidation.ok && stripeRefundIdInput.trim() ? (
              <Text style={styles.fieldErrorText}>{refundIdValidation.message}</Text>
            ) : null}

            <View style={styles.modalActions}>
              <Pressable
                accessibilityRole="button"
                disabled={actionLoading}
                onPress={closePendingModal}
                style={({ pressed }) => [styles.secondaryButton, pressed && !actionLoading && styles.secondaryButtonPressed]}>
                <Text style={styles.secondaryButtonText}>Cancel</Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                disabled={!reconcileConfirmEnabled}
                onPress={() => {
                  if (pendingOrder && refundIdValidation.ok) {
                    void confirmReconcileRefund(pendingOrder);
                  }
                }}
                style={({ pressed }) => [
                  styles.primaryButton,
                  !reconcileConfirmEnabled && styles.primaryButtonDisabled,
                  pressed && reconcileConfirmEnabled && styles.primaryButtonPressed,
                ]}>
                {actionLoading ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <Text style={styles.primaryButtonText}>Confirm Reconciliation</Text>
                )}
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

function matchesFilter(order: AdminFulfillmentOrderRecord, filter: FilterKey) {
  if (filter === 'all') {
    return true;
  }

  if (filter === 'needs_review') {
    return (
      order.paymentStatus === 'paid' &&
      (order.status === 'paid' || order.status === 'processing') &&
      (order.supplierStatus == null || order.supplierStatus === 'pending' || order.supplierStatus === 'not_sent')
    );
  }

  if (filter === 'pending_supplier') {
    return order.supplierStatus === 'pending' || order.supplierStatus === 'not_sent' || order.status === 'processing';
  }

  if (filter === 'completed') {
    return order.status === 'completed' || order.supplierStatus === 'successful';
  }

  return order.status === 'failed' || order.supplierStatus === 'failed';
}

function compareNeedsReviewOrders(left: AdminFulfillmentOrderRecord, right: AdminFulfillmentOrderRecord) {
  const leftRank = getNeedsReviewPriority(left);
  const rightRank = getNeedsReviewPriority(right);

  if (leftRank !== rightRank) {
    return leftRank - rightRank;
  }

  return new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime();
}

function getNeedsReviewPriority(order: AdminFulfillmentOrderRecord) {
  if ((order.supplierStatus == null || order.supplierStatus === 'not_sent') && !normalizeText(order.supplierReference)) {
    return 0;
  }

  if (order.supplierStatus === 'pending') {
    return 1;
  }

  return 2;
}

function isActionAllowed(action: ManualAction, order: AdminFulfillmentOrderRecord) {
  if (action === 'dry_run') {
    return canRunAdminDryRun(order);
  }

  if (action === 'live_manual') {
    return canRunAdminLiveManual(order);
  }

  return canRunAdminCheckStatus(order);
}

function isConsumerRecovery(order: AdminFulfillmentOrderRecord) {
  return Boolean(order.supplierReference?.trim()) &&
    (order.supplierStatus === 'failed' ||
      order.supplierStatus === 'pending');
}

function getActionBlockReason(action: ManualAction, order: AdminFulfillmentOrderRecord) {
  const refundBlock = getUnsafeFulfillmentBlockReason(order);
  if ((action === 'dry_run' || action === 'live_manual') && refundBlock) {
    return refundBlock;
  }

  if (action === 'dry_run') {
    if (!isRefundInformationAvailable(order)) {
      return 'Refund information is unavailable. Refresh to reload this order before fulfilling.';
    }
    return 'Dry Run is only available for paid orders in paid or processing status.';
  }

  if (action === 'live_manual') {
    if (!isRefundInformationAvailable(order)) {
      return 'Refund information is unavailable. Refresh to reload this order before fulfilling.';
    }

    if (order.paymentStatus !== 'paid') {
      return 'Live Manual Fulfill requires a paid order.';
    }

    if (order.status === 'completed' || order.supplierStatus === 'successful') {
      return 'Live Manual Fulfill is blocked because supplier delivery is already confirmed.';
    }

    if (normalizeText(order.supplierReference) && order.supplierStatus !== 'failed' && order.supplierStatus !== 'pending') {
      return 'Live Manual Fulfill is blocked while a supplier attempt is still in progress. Use Check Status.';
    }

    return 'Live Manual Fulfill sends only when this order has not been sent, or when a fresh supplier lookup allows recovery.';
  }

  if (order.paymentStatus !== 'paid' && order.paymentStatus !== 'refunded') {
    return 'Check Status requires a paid or refunded order.';
  }

  if (!normalizeText(order.supplierReference)) {
    return 'Check Status requires an existing supplier reference.';
  }

  return 'Check Status reconciles an existing supplier reference and does not send a new transaction.';
}

function isSuccessResponse(response: AdminFulfillmentActionResult | AdminRefundReconcileResult) {
  return typeof response === 'object' && response !== null && 'ok' in response && (response as { ok?: unknown }).ok === true;
}

function getResponseMessage(response: AdminFulfillmentActionResult | AdminRefundReconcileResult) {
  if (typeof response !== 'object' || response === null || !('message' in response)) {
    return null;
  }

  const message = (response as { message?: unknown }).message;
  return typeof message === 'string' && message.trim() ? message : null;
}

function actionLabel(action: ManualAction) {
  if (action === 'dry_run') return 'Dry Run';
  if (action === 'live_manual') return 'Live Manual Fulfill';
  return 'Check Status';
}

function getSupplierBadge(order: AdminFulfillmentOrderRecord): { label: string; tone: BadgeTone } {
  const supplierReference = normalizeText(order.supplierReference);

  if (order.status === 'completed') {
    return { label: 'Completed', tone: 'success' };
  }

  if (order.supplierStatus === 'successful') {
    return { label: 'Successful', tone: 'success' };
  }

  if (order.supplierStatus === 'pending') {
    return { label: 'Pending Supplier', tone: 'warning' };
  }

  if (order.supplierStatus === 'failed') {
    return { label: 'Failed', tone: 'danger' };
  }

  if ((order.supplierStatus == null || order.supplierStatus === 'not_sent') && !supplierReference) {
    return { label: 'Not Sent', tone: 'warning' };
  }

  return {
    label: order.supplierStatus ?? order.status,
    tone: statusTone(order.supplierStatus ?? order.status),
  };
}

function getSupplierHelperLine(order: AdminFulfillmentOrderRecord) {
  if (!isRefundInformationAvailable(order)) {
    return 'Refund information is unavailable. Refresh to reload this order before fulfilling.';
  }

  if (hasRecordedRefund(order)) {
    return 'Refund recorded. New fulfillment and live retry stay disabled. Check Status remains available when a supplier reference exists.';
  }

  if (order.status === 'completed' || order.supplierStatus === 'successful') {
    return 'Fulfillment completed.';
  }

  if (order.supplierStatus === 'pending') {
    return 'Run Check Status to reconcile.';
  }

  if (order.supplierStatus === 'failed') {
    return 'Check Status reconciles the saved supplier reference. Live Manual resends only after DT One shows the request was not accepted or was definitively rejected.';
  }

  if ((order.supplierStatus == null || order.supplierStatus === 'not_sent') && !normalizeText(order.supplierReference)) {
    return 'Ready for Live Manual Fulfill.';
  }

  return `Supplier status: ${order.supplierStatus ?? order.status}.`;
}

function formatAuditStatus(orderStatus: string | null, supplierStatus: string | null) {
  const parts = [orderStatus ? formatOrderStatusLabel(orderStatus) : null, supplierStatus ? getSupplierStatusLabel(supplierStatus) : null].filter(
    (part): part is string => Boolean(part),
  );

  return parts.length > 0 ? parts.join(' / ') : 'Unknown';
}

function formatOrderStatusLabel(value: string) {
  if (value === 'paid') return 'Paid';
  if (value === 'processing') return 'Processing';
  if (value === 'completed') return 'Completed';
  if (value === 'failed') return 'Failed';
  if (value === 'cancelled') return 'Cancelled';
  if (value === 'refunded') return 'Refunded';
  if (value === 'pending_payment') return 'Pending Payment';
  if (value === 'draft') return 'Draft';
  return value;
}

function getSupplierStatusLabel(value: string) {
  if (value === 'not_sent') return 'Not Sent';
  if (value === 'pending') return 'Pending Supplier';
  if (value === 'successful') return 'Successful';
  if (value === 'failed') return 'Failed';
  if (value === 'completed') return 'Completed';
  return value;
}

function shortOrderId(orderId: string) {
  return orderId.slice(0, 8);
}

function normalizeText(value: string | null | undefined) {
  return value?.trim() ?? '';
}

function matchesConfirmation(input: string, orderId: string) {
  const value = normalizeText(input).toLowerCase();
  return value === shortOrderId(orderId).toLowerCase() || value === orderId.toLowerCase();
}

function formatCreatedAt(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat('en', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

function formatMoney(value: number) {
  return `$${Number(value ?? 0).toFixed(2)}`;
}

function statusTone(value: string) {
  const status = value.toLowerCase();
  if (status === 'completed' || status === 'successful') return 'success';
  if (status === 'failed') return 'danger';
  if (status === 'processing' || status === 'pending') return 'warning';
  return 'neutral';
}

function Badge({ label, tone }: { label: string; tone: 'neutral' | 'success' | 'warning' | 'danger' }) {
  return <StatusBadge label={label} tone={tone} />;
}

function StatusBadge({ label, tone }: { label: string; tone: 'neutral' | 'success' | 'warning' | 'danger' }) {
  return (
    <View
      style={[
        styles.badge,
        tone === 'neutral' && styles.badgeNeutral,
        tone === 'success' && styles.badgeSuccess,
        tone === 'warning' && styles.badgeWarning,
        tone === 'danger' && styles.badgeDanger,
      ]}>
      <Text
        style={[
          styles.badgeText,
          tone === 'success' && styles.badgeTextSuccess,
          tone === 'warning' && styles.badgeTextWarning,
          tone === 'danger' && styles.badgeTextDanger,
        ]}>
        {label}
      </Text>
    </View>
  );
}

function FilterChip({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.filterChip, selected && styles.filterChipSelected, pressed && styles.filterChipPressed]}>
      <Text style={[styles.filterChipText, selected && styles.filterChipTextSelected]}>{label}</Text>
    </Pressable>
  );
}

function ActionButton({
  label,
  tone,
  disabled,
  onPress,
}: {
  label: string;
  tone: 'neutral' | 'primary';
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.actionButton,
        tone === 'primary' ? styles.actionButtonPrimary : styles.actionButtonNeutral,
        pressed && !disabled && styles.actionButtonPressed,
        disabled && styles.actionButtonDisabled,
      ]}>
      <Text style={[styles.actionButtonText, tone === 'primary' && styles.actionButtonTextPrimary]}>{label}</Text>
    </Pressable>
  );
}

function Detail({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <View style={styles.detailItem}>
      <Text style={styles.detailLabel}>{label}</Text>
      <Text style={[styles.detailValue, mono && styles.detailValueMono]} numberOfLines={2}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  consumerTableHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: '#F8FAFC',
    borderBottomWidth: 1,
    borderColor: Colors.light.border,
  },
  consumerColumnHeading: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.light.textSecondary,
  },
  consumerTableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 56,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderColor: Colors.light.border,
  },
  consumerTableRowCompact: {
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 6,
  },
  consumerCell: {
    fontSize: 13,
    color: Colors.light.text,
    minWidth: 0,
  },
  consumerChevron: {
    width: 24,
    textAlign: 'right',
    fontSize: 22,
    color: Colors.light.textSecondary,
  },

  consumerHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  consumerTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: Colors.light.text,
    flex: 1,
  },
  consumerMetrics: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  consumerMetric: {
    flexGrow: 1,
    flexBasis: 140,
    borderWidth: 1,
    borderColor: Colors.light.border,
    borderRadius: 10,
    padding: 12,
    gap: 4,
    backgroundColor: '#FFFFFF',
  },
  consumerMetricValue: {
    fontSize: 24,
    fontWeight: '700',
    color: Colors.light.text,
  },
  consumerToolbar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  consumerSearch: {
    flexGrow: 1,
    flexBasis: 180,
    minHeight: 38,
    borderWidth: 1,
    borderColor: Colors.light.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    fontSize: 13,
    color: Colors.light.text,
  },

  page: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  content: {
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.xl,
    paddingBottom: Spacing.xxl,
    gap: Spacing.lg,
  },
  hero: {
    gap: Spacing.sm,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: '#FFFFFF',
  },
  kicker: {
    fontSize: 12,
    lineHeight: 16,
    textTransform: 'uppercase',
    letterSpacing: 1,
    color: Colors.light.textTertiary,
    fontWeight: '700',
  },
  title: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: '700',
    color: Colors.light.text,
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
    color: Colors.light.textSecondary,
    maxWidth: 780,
  },
  badgeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xs,
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.md,
    flexWrap: 'wrap',
  },
  filterRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xs,
    flex: 1,
  },
  filterChip: {
    minHeight: 38,
    borderRadius: 999,
    paddingHorizontal: Spacing.md,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterChipSelected: {
    backgroundColor: Colors.light.primarySoft,
    borderColor: Colors.light.primary,
  },
  filterChipPressed: {
    opacity: 0.7,
  },
  filterChipText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
    fontWeight: '600',
  },
  filterChipTextSelected: {
    color: Colors.light.primary,
  },
  refreshButton: {
    minHeight: 40,
    borderRadius: 999,
    paddingHorizontal: Spacing.md,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  refreshButtonPressed: {
    opacity: 0.72,
  },
  refreshText: {
    fontSize: 14,
    lineHeight: 18,
    color: Colors.light.text,
    fontWeight: '600',
  },
  noticeCard: {
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: '#FFFFFF',
    padding: Spacing.lg,
    gap: Spacing.xs,
    alignItems: 'flex-start',
  },
  errorCard: {
    borderColor: '#FECACA',
    backgroundColor: '#FFF1F2',
  },
  noticeTitle: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '700',
    color: Colors.light.text,
  },
  noticeText: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.textSecondary,
  },
  orderList: {
    gap: Spacing.md,
  },
  orderCard: {
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: '#FFFFFF',
    padding: Spacing.lg,
    gap: Spacing.md,
  },
  orderHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.md,
  },
  orderHeaderBadges: {
    alignItems: 'flex-end',
    gap: Spacing.xs,
  },
  orderHeaderText: {
    flex: 1,
    gap: 2,
  },
  orderCreatedAt: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
    fontWeight: '600',
  },
  orderId: {
    fontSize: 18,
    lineHeight: 24,
    color: Colors.light.text,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  badge: {
    minHeight: 30,
    paddingHorizontal: Spacing.sm,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeNeutral: {
    borderColor: Colors.light.border,
    backgroundColor: '#F8FAFC',
  },
  badgeSuccess: {
    borderColor: '#BBF7D0',
    backgroundColor: '#F0FDF4',
  },
  badgeWarning: {
    borderColor: '#FDE68A',
    backgroundColor: '#FFFBEB',
  },
  badgeDanger: {
    borderColor: '#FECACA',
    backgroundColor: '#FEF2F2',
  },
  badgeText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
    color: Colors.light.textSecondary,
    textTransform: 'capitalize',
  },
  badgeTextSuccess: {
    color: '#15803D',
  },
  badgeTextWarning: {
    color: '#B45309',
  },
  badgeTextDanger: {
    color: '#B91C1C',
  },
  detailGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.md,
  },
  detailItem: {
    minWidth: 140,
    flexGrow: 1,
    gap: 4,
  },
  detailLabel: {
    fontSize: 11,
    lineHeight: 14,
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    color: Colors.light.textTertiary,
    fontWeight: '700',
  },
  detailValue: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.text,
    fontWeight: '600',
  },
  detailValueMono: {
    fontFamily: 'monospace',
    fontWeight: '500',
  },
  actionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
  },
  actionButton: {
    minHeight: 42,
    borderRadius: 999,
    paddingHorizontal: Spacing.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionButtonNeutral: {
    borderColor: Colors.light.border,
    backgroundColor: '#FFFFFF',
  },
  actionButtonPrimary: {
    borderColor: Colors.light.primary,
    backgroundColor: Colors.light.primary,
  },
  actionButtonDisabled: {
    opacity: 0.42,
  },
  actionButtonPressed: {
    opacity: 0.8,
  },
  actionButtonText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.text,
    fontWeight: '700',
  },
  actionButtonTextPrimary: {
    color: '#FFFFFF',
  },
  hintText: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.light.textTertiary,
  },
  hintTextSecondary: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.light.textSecondary,
  },
  resultCard: {
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: '#FFFFFF',
    padding: Spacing.lg,
    gap: Spacing.md,
  },
  recentActionsCard: {
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: '#FFFFFF',
    padding: Spacing.lg,
    gap: Spacing.md,
  },
  recentActionsList: {
    gap: Spacing.sm,
  },
  recentActionItem: {
    gap: 4,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: Colors.light.border,
  },
  recentActionTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  recentActionTime: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
    fontWeight: '700',
  },
  recentActionMeta: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.light.textSecondary,
    fontWeight: '600',
  },
  recentActionMessage: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.text,
  },
  resultHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.md,
  },
  sectionTitle: {
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '700',
    color: Colors.light.text,
  },
  resultSubtitle: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
  },
  successText: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.success,
    fontWeight: '600',
  },
  jsonText: {
    fontFamily: 'monospace',
    fontSize: 12,
    lineHeight: 18,
    color: Colors.light.text,
    minWidth: 500,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.36)',
    justifyContent: 'center',
    paddingHorizontal: Spacing.lg,
  },
  modalCard: {
    borderRadius: Radius.xl,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: Colors.light.border,
    padding: Spacing.lg,
    gap: Spacing.md,
  },
  modalTitle: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: '700',
    color: Colors.light.text,
  },
  modalSubtitle: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.textSecondary,
  },
  reconcileNotice: {
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: '#FDE68A',
    backgroundColor: '#FFFBEB',
    padding: Spacing.md,
  },
  reconcileNoticeText: {
    fontSize: 14,
    lineHeight: 20,
    color: '#92400E',
    fontWeight: '700',
  },
  confirmSummary: {
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: '#F8FAFC',
  },
  confirmLabel: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
    fontWeight: '600',
  },
  confirmInput: {
    minHeight: 48,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: Spacing.md,
    fontSize: 15,
    lineHeight: 20,
    color: Colors.light.text,
  },
  fieldErrorText: {
    fontSize: 13,
    lineHeight: 18,
    color: '#B91C1C',
    fontWeight: '600',
  },
  modalActions: {
    flexDirection: 'row',
    gap: Spacing.sm,
    justifyContent: 'flex-end',
    flexWrap: 'wrap',
  },
  secondaryButton: {
    minHeight: 46,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: Spacing.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryButtonPressed: {
    opacity: 0.8,
  },
  secondaryButtonText: {
    fontSize: 14,
    lineHeight: 18,
    color: Colors.light.text,
    fontWeight: '700',
  },
  primaryButton: {
    minHeight: 46,
    borderRadius: 999,
    backgroundColor: Colors.light.primary,
    paddingHorizontal: Spacing.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonPressed: {
    backgroundColor: Colors.light.primaryPressed,
  },
  primaryButtonDisabled: {
    opacity: 0.45,
  },
  primaryButtonText: {
    fontSize: 14,
    lineHeight: 18,
    color: '#FFFFFF',
    fontWeight: '700',
  },
});
