import React, { useState, useEffect, useRef } from "react";
import { useLocation, useNavigate, Link } from "react-router-dom";
import { ArrowLeft, Package, AlertCircle } from "lucide-react";
import type {
  ExtraSelection,
  MealPlanOrder,
  SelectedItemWithQuantity,
  CheckoutFormData,
  PlanInstance,
  CheckoutStep,
  PaymentMethod,
  PaymentProof,
} from "../../types";
import {
  capturePayPalPayment,
  createPendingOrder,
  startPayPalPayment,
  submitOrder,
  type PendingOrder,
} from "../../services/orderService";
import { menuService } from "../../services/menuService";
import {
  deriveDishMinimumState,
  deriveMinimumState,
  useStoreSettings,
} from "../../hooks/useStoreSettings";
import {
  fetchPublicSettings,
  SETTING_KEYS,
} from "../../services/settingsService";
import { getCategoryDisplayName } from "../../constants";
import { FALLBACK_IMAGE, onImgError } from "../../components/CachedImage";
import { thumbUrl } from "../../utils/thumbs";
import { generateSecureOrderRef } from "../../utils/validation";
import { canSubmitOrder, recordSubmission, getSecondsUntilNext } from "../../utils/rateLimiter";
import { PLAN_SLOTS } from "../../constants/planSlots";
import { pesoAmount } from "../../constants/orders";
import { groupPlanInstances, aggregateDishes } from "../../utils/mealPlanUtils";
import { SlotIcon } from "../../components/ui/SlotIcons";
import SummaryViewToggle, { type SummaryView } from "../../components/ui/SummaryViewToggle";
import StepIndicator from "./components/StepIndicator";
import DeliveryStep from "./components/DeliveryStep";
import PaymentStep from "./components/PaymentStep";
import OrderConfirmation, { type ConfirmedOrder } from "./components/OrderConfirmation";
import { clearDetails, loadDetails, saveDetails } from "../../utils/checkoutDetails";

interface CheckoutState {
  mealPlanOrders: MealPlanOrder[];
  selectedItems: SelectedItemWithQuantity[];
  planInstances?: PlanInstance[];
  extras?: ExtraSelection[];
  subtotal: number;
  /** Which service the cart belongs to, so we can link the customer back to it. */
  slug?: string;
}

/** Recover cart from sessionStorage when location.state is null (page refresh, direct URL). */
function findCartInSession(): CheckoutState | null {
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (!key?.startsWith("cart:")) continue;
      const raw = sessionStorage.getItem(key);
      if (!raw) continue;
      const snap = JSON.parse(raw);
      // Must match CART_VERSION in useOrderManagement: v1 snapshots name the two
      // retired plans, so restoring one yields a box with no price or limits.
      if (snap.version !== 2) continue;
      if (Date.now() - snap.savedAt > 86_400_000) continue;
      if (!snap.planInstances?.length) continue;

      const counts = new Map<string, { mealPlanId: number; quantity: number }>();
      for (const pi of snap.planInstances) {
        const seen = counts.get(pi.type);
        counts.set(pi.type, {
          mealPlanId: pi.mealPlanId,
          quantity: (seen?.quantity ?? 0) + 1,
        });
      }

      const mealPlanOrders: MealPlanOrder[] = [];
      counts.forEach((v, type) =>
        mealPlanOrders.push({ mealPlanId: v.mealPlanId, type, quantity: v.quantity })
      );

      const selectedItems = snap.planInstances.flatMap(
        (pi: PlanInstance) =>
          pi.items.map((item: PlanInstance["items"][number]) => ({
            ...item,
            quantity: 1,
          }))
      );

      return {
        mealPlanOrders,
        selectedItems,
        planInstances: snap.planInstances,
        extras: snap.extras ?? [],
        subtotal: snap.subtotal ?? 0,
        // Keys are `cart:<slug>` (useOrderManagement) — record the slug we
        // actually restored so we can send the customer back to it.
        slug: key.slice("cart:".length),
      };
    }
  } catch {
    /* unreadable snapshot — fall through to no cart */
  }
  return null;
}

const CATEGORY_ORDER = PLAN_SLOTS;

const CheckoutPage: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const routeState = location.state as
    | (CheckoutState & { confirmed?: undefined })
    | { confirmed: ConfirmedOrder }
    | null;
  // Once placed, the history entry holds the confirmation INSTEAD of the cart,
  // so refreshing the thank-you page can't bring back a payable checkout.
  const confirmed = routeState?.confirmed ?? null;
  const effectiveState = confirmed
    ? null
    : ((routeState as CheckoutState | null) ?? findCartInSession());

  // ─── Wizard state ───
  const [currentStep, setCurrentStep] = useState<CheckoutStep>("delivery");
  const [formData, setFormData] = useState<CheckoutFormData>(loadDetails);
  const updateFormData = (next: CheckoutFormData) => {
    setFormData(next);
    saveDetails(next);
  };
  // QR path: the uploaded receipt screenshot.
  const [paymentProof, setPaymentProof] = useState<PaymentProof | null>(null);
  // PayPal path: the order row, created and priced server-side the moment
  // PayPal is opened. Held so a cancelled payment can be retried against the
  // SAME order instead of creating a second one for the same cart.
  const [pendingOrder, setPendingOrder] = useState<PendingOrder | null>(null);
  // True once the buyer has approved a payment for `pendingOrder`.
  const approvedRef = useRef(false);
  const [status, setStatus] = useState<"idle" | "submitting" | "error">("idle");
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Honeypot field
  const [honeypot, setHoneypot] = useState("");

  // Order-minimum gate. Hooks must stay above the `!effectiveState` early return.
  const {
    minimumMealPlans,
    minimumQtyPerDish,
    error: settingsError,
    retry: retrySettings,
  } = useStoreSettings();
  const [checking, setChecking] = useState(false);
  const [gateError, setGateError] = useState<string | null>(null);
  const boxes = effectiveState?.planInstances?.length ?? 0;
  // The service's own floor (fetched from the cart's plans) beats the store
  // default. Until it loads, the default applies — verifyMinimum re-reads
  // everything live before any money moves either way.
  const [categoryMinBoxes, setCategoryMinBoxes] = useState<number | null>(null);
  const [categoryMinDishQty, setCategoryMinDishQty] = useState<number | null>(null);
  // Overview (default) collapses each build to one line per distinct dish so
  // a 45-box order reads at a glance; Detailed keeps every dish slot as its
  // own row. Purely presentational — same groupedBoxes data.
  const [summaryView, setSummaryView] = useState<SummaryView>("overview");
  useEffect(() => {
    const ids = (effectiveState?.planInstances ?? []).map((pi) => pi.mealPlanId);
    if (ids.length === 0) return;
    let active = true;
    menuService
      .fetchPlanCategoryMinimum(ids)
      .then((m) => {
        if (!active) return;
        setCategoryMinBoxes(m.minBoxes);
        setCategoryMinDishQty(m.minDishQty);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
    // The cart doesn't change while checkout is mounted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const min = deriveMinimumState(categoryMinBoxes ?? minimumMealPlans, boxes);
  const dishMin = deriveDishMinimumState(
    categoryMinDishQty ?? minimumQtyPerDish,
    effectiveState?.planInstances ?? [],
    effectiveState?.extras ?? [],
  );

  /**
   * Fresh read straight from the DB, bypassing the module cache, so an admin
   * raising the minimum mid-session can't strand a customer who has already
   * paid. Runs before the payment QR is shown and again before the receipt is
   * uploaded.
   *
   * Returns the problem, or null when the order is good. `canRetry` separates a
   * dropped connection from an order that breaks a rule. It is returned rather
   * than only stored because a caller reading state straight after the await
   * sees the value from before the check. The text says nothing about money:
   * only the caller knows whether the customer may already have paid.
   */
  const verifyMinimum = async (): Promise<{ text: string; canRetry: boolean } | null> => {
    setChecking(true);
    try {
      const cartPlans = effectiveState?.planInstances ?? [];
      const cartExtras = effectiveState?.extras ?? [];
      const dishIds = [
        ...new Set([
          ...cartPlans.flatMap((pi) => pi.items.map((ai) => ai.menuItemId)),
          ...cartExtras.map((e) => e.menuItemId),
        ]),
      ];
      // Three independent live reads: the store defaults, the cart's service
      // floor, and the per-dish overrides. In parallel, one round trip not three.
      const [s, liveCatMin, liveOverrides] = await Promise.all([
        fetchPublicSettings(),
        menuService.fetchPlanCategoryMinimum(cartPlans.map((pi) => pi.mealPlanId)),
        menuService.fetchDishMinimums(dishIds),
      ]);
      const raw = s[SETTING_KEYS.minimumMealPlans];
      const liveDefault =
        typeof raw === "number" && Number.isInteger(raw) && raw >= 0 ? raw : 0;
      const live = liveCatMin.minBoxes ?? liveDefault;
      if (boxes > 0 && boxes < live) {
        return {
          text: `The minimum order size is ${live} lunch boxes. Your order has ${boxes}, so it needs ${live - boxes} more.`,
          canRetry: false,
        };
      }
      // Same fresh read for the per-dish floor — INCLUDING the per-dish
      // overrides. The cart's minQty snapshots can be a day stale, and this
      // gate exists precisely so the server's post-payment check never fires;
      // so ask menu_items what the server will actually enforce.
      const rawDish = s[SETTING_KEYS.minimumQtyPerDish];
      const liveDish =
        typeof rawDish === "number" && Number.isInteger(rawDish) && rawDish >= 0
          ? rawDish
          : 0;
      const livePlans = cartPlans.map((pi) => ({
        ...pi,
        items: pi.items.map((ai) =>
          liveOverrides.has(ai.menuItemId)
            ? { ...ai, minQty: liveOverrides.get(ai.menuItemId) ?? null }
            : ai,
        ),
      }));
      const liveExtras = cartExtras.map((e) =>
        liveOverrides.has(e.menuItemId)
          ? { ...e, minQty: liveOverrides.get(e.menuItemId) ?? null }
          : e,
      );
      // The service's own per-dish floor beats the store default, exactly as
      // create_order v11 resolves it.
      const liveDishMin = deriveDishMinimumState(
        liveCatMin.minDishQty ?? liveDish,
        livePlans,
        liveExtras,
      );
      if (boxes > 0 && liveDishMin.violations.length > 0) {
        const v = liveDishMin.violations[0];
        return {
          text: `Each dish needs at least ${v.required} servings once it's in your order. "${v.name}" has ${v.current}, so add ${v.remaining} more or take it out.`,
          canRetry: false,
        };
      }
      return null;
    } catch {
      return {
        text: "We couldn't confirm this store's order rules just now. Please check your connection and try again.",
        canRetry: true,
      };
    } finally {
      setChecking(false);
    }
  };

  // Redirect if there is nothing to check out and nothing just placed
  useEffect(() => {
    if (!effectiveState && !confirmed) {
      navigate("/meals", { replace: true });
    }
  }, [effectiveState, confirmed, navigate]);

  if (confirmed) return <OrderConfirmation order={confirmed} />;
  if (!effectiveState) return null;

  const { mealPlanOrders, selectedItems, planInstances, subtotal } = effectiveState;

  // Sort plan instances by displayOrder
  const sortedPlanInstances = planInstances
    ? [...planInstances].sort((a, b) => a.displayOrder - b.displayOrder)
    : null;

  // Identical boxes collapse into one summary card with a count — a 30-box
  // order is usually two or three builds, and must read that way instead of
  // thirty near-identical cards. Same grouping the admin order view uses:
  // signature = plan + its dishes (by id, sorted so order can't split groups).
  const groupedBoxes = sortedPlanInstances
    ? groupPlanInstances(sortedPlanInstances)
    : null;

  // ─── Step handlers ───
  // Gate the transition BEFORE the payment QR is rendered. This is what stops
  // the rule from being enforced only after the customer has already paid.
  const handleContinueToPayment = async () => {
    if (checking) return;
    setGateError(null);
    const problem = await verifyMinimum();
    if (problem) {
      setGateError(`${problem.text} Nothing has been charged.`);
      return;
    }
    setCurrentStep("payment");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleBackToDelivery = () => {
    setCurrentStep("delivery");
    // Going back can change the cart or the delivery details, so the priced
    // order that was created for the previous state must not be paid against.
    // It stays in the database as an abandoned awaiting_payment row, which is
    // exactly what it is. The exception is an order whose payment was approved
    // but not confirmed: it may be paid, and only paying against that SAME
    // order lets the server refuse a second charge.
    if (!approvedRef.current) setPendingOrder(null);
    setSubmitError(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  /** Order placed: forget the cart and the typed details, show the thank-you page. */
  const finishOrder = (orderRef: string, method: PaymentMethod) => {
    recordSubmission();
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key?.startsWith("cart:")) sessionStorage.removeItem(key);
    }
    clearDetails();
    navigate("/checkout", {
      replace: true,
      state: { confirmed: { orderRef, email: formData.email, method } },
    });
    // Instant: a smooth scroll left the reference off screen as the page appeared.
    window.scrollTo({ top: 0, behavior: "instant" });
  };

  /**
   * QR-path submit: the customer says they have already transferred the money
   * and uploaded the receipt. Same flow as before PayPal existed — the order is
   * created as manual_proof, emails fire on creation, the admin verifies the
   * receipt by eye.
   */
  const handleSubmit = async () => {
    // Honeypot check. Never fake a success here: a browser extension can fill
    // the hidden field too, and that customer would be left with a made-up
    // reference and no order.
    if (honeypot) {
      setSubmitError(
        "We couldn't send your order, so it hasn't been placed. If you've already paid, don't pay again.",
      );
      return;
    }

    // Rate limit check
    if (!canSubmitOrder()) {
      const secs = getSecondsUntilNext();
      setSubmitError(`Please wait ${secs}s before submitting another order.`);
      return;
    }

    if (!paymentProof) {
      setSubmitError("Please upload your payment receipt before submitting.");
      return;
    }

    // Re-check before the proof upload so a doomed order never orphans a blob
    // in the payment-proofs bucket.
    setSubmitError(null);
    const problem = await verifyMinimum();
    if (problem) {
      // They have most likely paid by now, so say what happened to the order.
      setSubmitError(
        problem.canRetry
          ? `${problem.text} Your order hasn't been sent yet. If you've already paid, don't pay again: your receipt is still attached here.`
          : `${problem.text} Your order hasn't been sent. If you've already paid, don't pay again.`,
      );
      return;
    }

    setStatus("submitting");
    setSubmitError(null);

    const ref = generateSecureOrderRef();

    try {
      const { orderRef: savedRef } = await submitOrder({
        customer: formData,
        order: {
          mealPlans: mealPlanOrders,
          items: selectedItems.map((i) => ({
            menuItemId: i.menuItemId,
            name: i.name,
            type: i.type,
            image: i.image,
          })),
          subtotal,
          planInstances: planInstances || undefined,
          extras: (effectiveState?.extras ?? []).map((e) => ({
            menuItemId: e.menuItemId,
            qty: e.qty,
          })),
        },
        orderRef: ref,
        paymentProof: {
          base64: paymentProof.base64,
          mimeType: paymentProof.mimeType,
          fileName: paymentProof.fileName,
        },
      });

      finishOrder(savedRef, "qr");
    } catch (e) {
      // Bind the error — a bare catch made a correctly-firing server rejection
      // indistinguishable from a network failure. submitOrder has already
      // mapped this to customer-safe copy (which allows for the possibility
      // that the customer paid by QR before submitting).
      setStatus("error");
      setSubmitError(
        e instanceof Error
          ? e.message
          : "Something went wrong and your order was not placed. Please contact us.",
      );
    }
  };

  /**
   * PayPal's createOrder. Prices and creates the order server-side, then opens
   * a PayPal order against the total the DATABASE computed.
   *
   * Every cart rejection lands here, before the buyer reaches PayPal — the
   * opposite of the old QR flow, where a minimum could be enforced after
   * someone had already transferred money.
   */
  const handleCreatePayPalOrder = async (): Promise<string> => {
    // Honeypot: pretend to succeed without touching PayPal or the database.
    if (honeypot) {
      throw new Error("We couldn't start the payment. Please try again.");
    }

    if (!canSubmitOrder()) {
      throw new Error(
        `Please wait ${getSecondsUntilNext()}s before trying again.`,
      );
    }

    // Re-check the order minimum against live settings before anything is
    // created — the admin may have changed it while this tab sat open.
    setSubmitError(null);
    const problem = await verifyMinimum();
    if (problem) throw new Error(`${problem.text} Nothing has been charged.`);

    // Reuse the order from a cancelled attempt: same cart, same row, and the
    // Edge Function returns the same PayPal order for it.
    let pending = pendingOrder;
    if (!pending) {
      pending = await createPendingOrder({
        customer: formData,
        order: {
          mealPlans: mealPlanOrders,
          items: selectedItems.map((i) => ({
            menuItemId: i.menuItemId,
            name: i.name,
            type: i.type,
            image: i.image,
          })),
          subtotal,
          planInstances: planInstances || undefined,
          extras: (effectiveState?.extras ?? []).map((e) => ({
            menuItemId: e.menuItemId,
            qty: e.qty,
          })),
        },
        orderRef: generateSecureOrderRef(),
      });
      setPendingOrder(pending);
    }

    return startPayPalPayment(pending);
  };

  /**
   * PayPal's onApprove. Captures the payment; the Edge Function verifies the
   * captured amount against the stored total before marking the order paid,
   * and that stamp is what releases the confirmation emails.
   */
  const handlePayPalApproved = async (): Promise<void> => {
    if (!pendingOrder) {
      throw new Error(
        "We lost track of your order. Please contact us before paying again.",
      );
    }

    approvedRef.current = true;
    setStatus("submitting");
    try {
      const { orderRef: ref } = await capturePayPalPayment(pendingOrder);
      finishOrder(ref, "paypal");
    } catch (e) {
      setStatus("error");
      // Re-thrown so PaymentStep can show it next to the buttons; the copy is
      // already customer-safe (capturePayPalPayment maps it).
      throw e;
    }
  };

  // ─── Order Summary (shared between steps) ───
  const OrderSummary = (
    <div className="bg-white rounded-2xl shadow-sm p-5 lg:sticky lg:top-8">
      <div className="flex items-center justify-between mb-4">
        <h2 className="font-arvo font-bold text-brand-text text-lg">
          Order Summary
        </h2>
        {sortedPlanInstances && sortedPlanInstances.length > 0 && (
          <span className="rounded-full bg-brand-primary/10 px-2.5 py-1 font-poppins text-xs font-semibold text-brand-primary tabular-nums">
            {sortedPlanInstances.length}{" "}
            {sortedPlanInstances.length === 1 ? "box" : "boxes"}
          </span>
        )}
      </div>

      {/* Overview (default) is the wide at-a-glance version; Detailed lists
          every dish slot. */}
      {groupedBoxes && groupedBoxes.length > 0 && (
        <SummaryViewToggle
          value={summaryView}
          onChange={setSummaryView}
          className="mb-4"
        />
      )}

      {groupedBoxes && groupedBoxes.length > 0 && summaryView === "overview" ? (
        /* ── Overview: one compact tile per build, one line per distinct
              dish — no card per dish slot. Wide: tiles flow into columns. ── */
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mb-4">
          {groupedBoxes.map((group) => (
            <div
              key={group.sample.id}
              className="border border-brand-divider rounded-xl px-3 py-2.5"
            >
              <div className="flex items-center gap-2 mb-1.5">
                <span className="font-poppins text-sm font-semibold text-brand-text min-w-0 truncate">
                  {group.type}
                </span>
                <span className="ml-auto shrink-0 rounded-full bg-brand-primary px-2 py-0.5 font-poppins text-xs font-bold text-white tabular-nums">
                  &times;{group.count}
                </span>
              </div>
              {aggregateDishes(group.sample.items).map((dish) => (
                <div
                  key={`${dish.type}-${dish.name}`}
                  className="flex items-center gap-1.5 py-0.5 min-w-0"
                >
                  <SlotIcon slot={dish.type} size={11} className="shrink-0" />
                  <div className="w-5 h-5 rounded overflow-hidden shrink-0 border border-brand-divider/50">
                    <img
                      src={thumbUrl(dish.image) || FALLBACK_IMAGE}
                      data-full={dish.image}
                      onError={onImgError}
                      alt=""
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <span className="font-poppins text-xs text-brand-text capitalize truncate">
                    {dish.qty > 1 && (
                      <span className="font-semibold tabular-nums">{dish.qty}&times; </span>
                    )}
                    {dish.name}
                  </span>
                </div>
              ))}
              {group.sample.items.length === 0 && (
                <p className="font-poppins text-xs text-brand-text/30 italic py-1">
                  No dishes selected
                </p>
              )}
            </div>
          ))}
        </div>
      ) : groupedBoxes && groupedBoxes.length > 0 ? (
        <div className="space-y-3 mb-4">
          {groupedBoxes.map((group) => (
            <div
              key={group.sample.id}
              className="border border-brand-divider rounded-xl overflow-hidden"
            >
              <div className="px-3 py-2.5 bg-brand-secondary/50 flex items-center gap-2">
                <Package size={14} className="text-brand-primary shrink-0" />
                <span className="font-poppins text-sm font-semibold text-brand-text min-w-0 truncate">
                  {group.type}
                </span>
                <span className="ml-auto shrink-0 rounded-full bg-brand-primary px-2 py-0.5 font-poppins text-xs font-bold text-white tabular-nums">
                  ×{group.count}
                </span>
              </div>
              <div className="px-3 py-2 space-y-2">
                {CATEGORY_ORDER.map((catType) => {
                  const items = group.sample.items.filter(
                    (item) => item.type === catType,
                  );
                  if (items.length === 0) return null;
                  return (
                    <div key={catType}>
                      <p className="font-poppins text-[0.65rem] font-semibold text-brand-text/40 uppercase tracking-wider mb-1">
                        {getCategoryDisplayName(catType)}
                      </p>
                      {items.map((item) => (
                        <div key={item.instanceId} className="flex items-center gap-2 py-1">
                          <div className="w-7 h-7 rounded-md overflow-hidden shrink-0 border border-brand-divider/50">
                            <img
                              src={thumbUrl(item.image) || FALLBACK_IMAGE}
                              data-full={item.image}
                              onError={onImgError}
                              alt={item.name}
                              className="w-full h-full object-cover"
                            />
                          </div>
                          <span className="font-poppins text-sm text-brand-text capitalize truncate">
                            {item.name}
                          </span>
                        </div>
                      ))}
                    </div>
                  );
                })}
                {group.sample.items.length === 0 && (
                  <p className="font-poppins text-xs text-brand-text/30 italic py-1">
                    No dishes selected
                  </p>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        /* Fallback: flat item list */
        <>
          <div className="space-y-3 mb-4">
            {mealPlanOrders.map((plan) => (
              <div
                key={plan.type}
                className="flex items-center justify-between py-2 border-b border-brand-divider/50 last:border-b-0"
              >
                <div>
                  <p className="font-poppins text-sm font-medium text-brand-text">
                    {plan.type}
                  </p>
                  <p className="font-poppins text-xs text-brand-text/50">
                    x{plan.quantity}
                  </p>
                </div>
              </div>
            ))}
          </div>
          {selectedItems.length > 0 && (
            <div className="mb-4">
              <h3 className="font-poppins text-xs font-semibold text-brand-text/50 uppercase tracking-wider mb-2">
                Selected Items
              </h3>
              <div className="space-y-2">
                {selectedItems.map((item) => (
                  <div key={item.instanceId} className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg overflow-hidden shrink-0 border border-brand-divider/50">
                      <img
                        src={thumbUrl(item.image) || FALLBACK_IMAGE}
                        data-full={item.image}
                        onError={onImgError}
                        alt={item.name}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <span className="font-poppins text-sm text-brand-text capitalize truncate">
                      {item.name}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {/* Extras — à la carte, shown once with their own line totals */}
      {(effectiveState?.extras?.length ?? 0) > 0 && (
        <div className="border border-brand-divider rounded-xl overflow-hidden mb-4">
          <div className="px-3 py-2.5 bg-brand-secondary/50 flex items-center gap-2">
            <Package size={14} className="text-brand-primary shrink-0" />
            <span className="font-poppins text-sm font-semibold text-brand-text">
              Extras
            </span>
          </div>
          <div className="px-3 py-2 space-y-1">
            {(effectiveState?.extras ?? []).map((e) => (
              <div key={e.menuItemId} className="flex items-center gap-2 py-1">
                <div className="w-7 h-7 rounded-md overflow-hidden shrink-0 border border-brand-divider/50">
                  <img
                    src={thumbUrl(e.image) || FALLBACK_IMAGE}
                    data-full={e.image}
                    onError={onImgError}
                    alt={e.name}
                    className="w-full h-full object-cover"
                  />
                </div>
                <span className="font-poppins text-sm text-brand-text capitalize truncate">
                  <span className="font-semibold tabular-nums">{e.qty}&times; </span>
                  {e.name}
                  <span className="text-brand-text/40"> @ {pesoAmount(e.price)}</span>
                </span>
                <span className="ml-auto shrink-0 font-poppins text-sm text-brand-text/60 tabular-nums">
                  {pesoAmount(e.price * e.qty)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Subtotal */}
      <div className="flex items-center justify-between pt-3 border-t border-brand-divider">
        <span className="font-poppins text-sm text-brand-text/50">Subtotal</span>
        <span className="font-arvo font-bold text-xl text-brand-primary tabular-nums">
          {pesoAmount(subtotal)}
        </span>
      </div>
    </div>
  );

  // ─── CHECKOUT WIZARD ───
  return (
    <div className="min-h-screen bg-brand-secondary">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 md:px-10 lg:px-12 pt-6 pb-12 md:pt-10 md:pb-16">
        {/* Back link */}
        <button
          onClick={() =>
            currentStep === "payment" ? handleBackToDelivery() : navigate(-1)
          }
          className="inline-flex items-center gap-2 text-brand-text hover:text-brand-primary mb-6 font-poppins text-sm transition-colors"
        >
          <ArrowLeft size={16} />
          {currentStep === "payment" ? "Back to Delivery" : "Back to Order"}
        </button>

        <h1 className="font-arvo font-bold text-2xl md:text-3xl text-brand-text mb-2">
          Checkout
        </h1>

        {/* Step indicator */}
        <StepIndicator current={currentStep} />

        {/* Honeypot — hidden from humans, visible to bots */}
        <div
          style={{ position: "absolute", left: "-9999px", top: "-9999px" }}
          aria-hidden="true"
        >
          <input
            type="text"
            // Not a name autofill recognises ("company" was).
            name="mm_leave_blank"
            tabIndex={-1}
            autoComplete="off"
            data-1p-ignore
            data-lpignore="true"
            value={honeypot}
            onChange={(e) => setHoneypot(e.target.value)}
          />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-5 gap-8">
          {/* ─── LEFT: Order Summary (2 cols) ─── */}
          <div className="lg:col-span-2 order-2 lg:order-1">{OrderSummary}</div>

          {/* ─── RIGHT: Step Content (3 cols) ─── */}
          <div className="lg:col-span-3 order-1 lg:order-2">
            <div className="bg-white rounded-2xl shadow-sm p-6 md:p-8">
              {/* A below-minimum (or unverifiable) cart gets an explanation and
                  a way out — NOT a silent navigate() that would teleport the
                  customer and destroy half-typed delivery details. */}
              {boxes > 0 && (min.blocked || dishMin.blocked) ? (
                <div className="text-center py-6">
                  <AlertCircle
                    size={40}
                    className="mx-auto mb-4 text-brand-primary"
                  />
                  <h2 className="font-arvo font-bold text-brand-text text-lg mb-2">
                    {settingsError
                      ? "Couldn't load the order rules"
                      : min.blocked
                        ? "A few more lunch boxes needed"
                        : "Some dishes need more servings"}
                  </h2>
                  <p className="font-poppins text-sm text-brand-text/60 mb-6 max-w-sm mx-auto leading-relaxed">
                    {settingsError
                      ? "We couldn't confirm this store's order rules just now. Please check your connection and try again — nothing has been charged."
                      : min.blocked
                        ? `Your order has ${boxes} lunch ${boxes === 1 ? "box" : "boxes"}. Orders need at least ${min.minimum} before we can take it. Nothing has been charged.`
                        : `Each dish in your order has a per-order minimum. Still short: ${dishMin.violations
                          .map((v) => `${v.name} (${v.current}/${v.required})`)
                          .join(", ")}. Please go back and top them up, or take them out. Nothing has been charged.`}
                  </p>
                  <button
                    onClick={() =>
                      settingsError
                        ? retrySettings()
                        : navigate(
                          effectiveState.slug
                            ? `/services/${effectiveState.slug}`
                            : "/meals",
                        )
                    }
                    className="px-6 py-3 rounded-xl bg-brand-primary text-white font-poppins font-semibold hover:bg-brand-primary/90 transition-colors cursor-pointer"
                  >
                    {settingsError ? "Retry" : "Back to your order"}
                  </button>
                </div>
              ) : (
                <>
                  {currentStep === "delivery" && (
                    <>
                      <h2 className="font-arvo font-bold text-brand-text text-lg mb-5">
                        Delivery Details
                      </h2>
                      <DeliveryStep
                        formData={formData}
                        onChange={updateFormData}
                        onContinue={handleContinueToPayment}
                        isChecking={checking}
                        error={gateError}
                      />
                    </>
                  )}

                  {currentStep === "payment" && (
                    <>
                      <h2 className="font-arvo font-bold text-brand-text text-lg mb-5">
                        Payment
                      </h2>
                      <PaymentStep
                        subtotal={subtotal}
                        paymentProof={paymentProof}
                        onProofChange={setPaymentProof}
                        onSubmit={handleSubmit}
                        isSubmitting={status === "submitting" || checking}
                        onBack={handleBackToDelivery}
                        onCreateOrder={handleCreatePayPalOrder}
                        onApprove={handlePayPalApproved}
                        error={
                          submitError ? (
                            <span>
                              {submitError}{" "}
                              <Link
                                to="/contact"
                                className="underline font-semibold"
                              >
                                Contact us
                              </Link>
                            </span>
                          ) : null
                        }
                      />
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default CheckoutPage;
