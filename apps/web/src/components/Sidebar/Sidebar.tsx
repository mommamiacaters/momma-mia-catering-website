import React, { useEffect, useState, useRef } from "react";
import {
  X,
  ShoppingBag,
  Trash2,
  Package,
  Plus,
  ChevronRight,
  Minus,
  ChevronLeft,
  AlertCircle,
  Check,
  GripVertical,
  ChevronUp,
  ChevronDown,
  Crosshair,
  Loader2,
  RotateCcw,
} from "lucide-react";
import { pesoAmount } from "../../constants/orders";
import type {
  ExtraSelection,
  MealPlanType,
  PlanInstance,
} from "../../types";
import { isPlanInstanceComplete, groupPlanInstances, aggregateDishes } from "../../utils/mealPlanUtils";
import { PLAN_SLOT_META } from "../../constants/planSlots";
import { CompositionIcons, SlotIcon } from "../ui/SlotIcons";
import {
  deriveDishMinimumState,
  deriveMinimumState,
  useStoreSettings,
} from "../../hooks/useStoreSettings";
import { FALLBACK_IMAGE, onImgError } from "../CachedImage";
import { thumbUrl } from "../../utils/thumbs";
import SummaryViewToggle, { type SummaryView } from "../ui/SummaryViewToggle";
import { usePresence } from "../../hooks/usePresence";

type CartSnapshot = { planInstances?: PlanInstance[]; extras?: ExtraSelection[] };

/** Remove a build / an extra / everything, each undoable (useOrderManagement). */
export interface CartEditActions {
  removePlanGroup: (ids: string[]) => PlanInstance[];
  addPlanCopies: (sampleId: string, n: number) => void;
  removeExtraLine: (menuItemId: string) => ExtraSelection[];
  clearOrder: () => { planInstances: PlanInstance[]; extras: ExtraSelection[] };
  restoreCart: (snapshot: CartSnapshot) => void;
}

/**
 * [− n +] for one build in the bag. Small and pill-shaped so the card stays
 * calm; the count is typeable for big jumps. At 1 the − becomes a trash can
 * (removing the last box removes the line). Whether a change is allowed is
 * the parent's call — it knows the meal plan's total across all lines.
 */
function QtyStepper({
  count, label, onChange,
}: {
  count: number;
  label: string;
  onChange: (next: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  // Escape blurs the field, and blur commits — this flag makes that blur a no-op.
  const cancelled = useRef(false);
  const atLast = count <= 1;
  const commit = () => {
    if (cancelled.current) {
      cancelled.current = false;
      setDraft(null);
      return;
    }
    if (draft === null) return;
    const n = parseInt(draft, 10);
    setDraft(null);
    if (!Number.isFinite(n) || n === count) return;
    onChange(Math.min(Math.max(0, n), 999));
  };
  const btn =
    "relative before:absolute before:-inset-1.5 before:content-[''] w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/40";
  return (
    <div className="shrink-0 self-center flex items-center gap-0.5 rounded-full border border-brand-divider bg-white p-0.5">
      <button
        type="button"
        onClick={() => onChange(count - 1)}
        className={`${btn} ${atLast ? "text-brand-text/50 hover:bg-red-50 hover:text-red-600" : "text-brand-text hover:bg-brand-secondary"}`}
        aria-label={atLast ? `Remove ${label}` : `One fewer ${label}`}
      >
        {atLast ? <Trash2 size={14} /> : <Minus size={14} />}
      </button>
      <input
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        value={draft ?? String(count)}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value.replace(/\D/g, "").slice(0, 3))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            // Cancel the edit only — don't let the drawer's Escape-to-close see it.
            e.stopPropagation();
            e.nativeEvent.stopImmediatePropagation();
            cancelled.current = true;
            e.currentTarget.blur();
          }
        }}
        className="w-9 bg-transparent text-center font-poppins text-sm font-semibold text-brand-text tabular-nums focus:outline-none"
        aria-label={`${label} quantity`}
      />
      <button
        type="button"
        onClick={() => onChange(count + 1)}
        className={`${btn} text-brand-primary hover:bg-brand-primary/10`}
        aria-label={`One more ${label}`}
      >
        <Plus size={14} />
      </button>
    </div>
  );
}

/** How long the "Removed … · Undo" bar stays up. */
const UNDO_MS = 6000;

interface ShoppingBagSidebarProps {
  visible: boolean;
  /** À-la-carte extras riding the order (Add-ons, Café Menu). */
  extras?: ExtraSelection[];
  onHide: () => void;
  planInstances: PlanInstance[];
  activePlanInstanceId: string | null;
  onSetActivePlan: (id: string | null) => void;
  onRemovePlanInstance: (id: string) => void;
  onReorderPlanInstances: (fromIndex: number, toIndex: number) => void;
  onAssignedItemRemove: (instanceId: string) => void;
  getMealPlanPrice: (type: MealPlanType) => number;
  getMealPlanLimits: (type: MealPlanType) => Record<string, number>;
  calculateTotalPrice: () => number;
  getTotalMealPlanCount: () => number;
  onMoveItem: (
    sourcePlanId: string,
    itemInstanceId: string,
    targetPlanId: string,
    targetItemInstanceId?: string
  ) => void;
  onCheckout?: () => void;
  cartActions?: CartEditActions;
  /** This service's own order minimum; null = the store default applies. */
  categoryMinBoxes?: number | null;
  /** This service's per-dish floor; null = the store default applies. */
  categoryMinDishQty?: number | null;
}

const CATEGORY_META = PLAN_SLOT_META.map(({ slot, label }) => ({
  type: slot,
  label,
}));

const ShoppingBagSidebar: React.FC<ShoppingBagSidebarProps> = ({
  visible,
  extras = [],
  onHide,
  planInstances,
  activePlanInstanceId,
  onSetActivePlan,
  onRemovePlanInstance,
  onReorderPlanInstances,
  onAssignedItemRemove,
  getMealPlanPrice,
  getMealPlanLimits,
  calculateTotalPrice,
  getTotalMealPlanCount,
  onMoveItem,
  onCheckout,
  cartActions,
  categoryMinBoxes = null,
  categoryMinDishQty = null,
}) => {
  const {
    minimumMealPlans,
    minimumQtyPerDish,
    error: settingsError,
    retry: retrySettings,
  } = useStoreSettings();
  const isCartEmpty = planInstances.length === 0;

  // ── Remove / clear with Undo ────────────────────────────────────────────
  // Removal is instant (no "are you sure?" per card — it's undoable), and the
  // bar below the list offers Undo for UNDO_MS. "Clear order" is the one
  // two-step action: it wipes everything, so it asks inline first.
  const [undo, setUndo] = useState<{ label: string; snapshot: CartSnapshot } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  /**
   * Line whose "this would take the meal plan below its minimum — remove the
   * whole plan?" prompt is open (keyed by the line's group signature).
   */
  const [confirmLine, setConfirmLine] = useState<string | null>(null);
  const undoTimer = useRef<number | null>(null);
  const offerUndo = (label: string, snapshot: CartSnapshot) => {
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
    setUndo({ label, snapshot });
    undoTimer.current = window.setTimeout(() => setUndo(null), UNDO_MS);
  };
  const handleUndo = () => {
    if (!undo || !cartActions) return;
    cartActions.restoreCart(undo.snapshot);
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
    setUndo(null);
  };
  useEffect(() => () => {
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
  }, []);
  // A closed drawer forgets a half-finished "Clear order?" prompt.
  useEffect(() => {
    if (!visible) {
      setConfirmClear(false);
      setConfirmLine(null);
    }
  }, [visible]);
  const totalMealPlans = getTotalMealPlanCount();
  // blocked is true while the minimum is still unknown, so there is neither a
  // load-window flash nor a load-window bypass. The service's own floor beats
  // the store default.
  const min = deriveMinimumState(categoryMinBoxes ?? minimumMealPlans, totalMealPlans);
  // The service's own per-dish floor beats the store default, as in v11.
  const dishMin = deriveDishMinimumState(
    categoryMinDishQty ?? minimumQtyPerDish,
    planInstances,
    extras,
  );
  const allBoxesFilled =
    planInstances.length > 0 &&
    planInstances.every((pi) => isPlanInstanceComplete(pi, getMealPlanLimits(pi.type)));
  const canCheckout = !min.blocked && !dishMin.blocked && allBoxesFilled;

  // Plan reorder drag state
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const dragCounter = useRef(0);

  // Item swap drag state (for swapping dishes between plans)
  const [itemDragState, setItemDragState] = useState<{
    sourcePlanId: string;
    itemInstanceId: string;
    itemType: string;
  } | null>(null);
  const [itemDropTarget, setItemDropTarget] = useState<{
    planId: string;
    category: string;
    itemInstanceId?: string;
  } | null>(null);

  // Detect coarse pointer (touch devices)
  const [isTouch, setIsTouch] = useState(false);
  useEffect(() => {
    setIsTouch(window.matchMedia("(pointer: coarse)").matches);
  }, []);

  // Overview (default) reads the order as builds; Detailed is the per-box
  // editor. The toggle only renders on lg — below that, box editing belongs
  // to the lunch-box sheet and the bag stays in overview.
  const [view, setView] = useState<SummaryView>("overview");

  // The drawer is always mounted (the slide-out needs the shell), but its box
  // lists used to render while CLOSED too — at a big order that reconciled
  // hundreds of invisible cards on every picker click. Content mounts on open
  // and survives the 200ms exit slide.
  const contentLive = usePresence(visible, 250);

  // Sort by displayOrder for rendering
  const sortedInstances = [...planInstances].sort(
    (a, b) => a.displayOrder - b.displayOrder
  );

  // Instance numbering per type
  const instanceNumbers = new Map<string, number>();
  const typeCounters = new Map<MealPlanType, number>();
  for (const pi of sortedInstances) {
    const n = (typeCounters.get(pi.type) || 0) + 1;
    typeCounters.set(pi.type, n);
    instanceNumbers.set(pi.id, n);
  }

  // Escape key + body scroll lock. Only the OPEN sidebar may touch body
  // overflow — writing "" while closed stomps whichever other overlay
  // (lightbox, modal, lunch-box sheet) is holding the lock.
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && visible) onHide();
    };
    document.addEventListener("keydown", handleEscape);

    if (!visible) {
      return () => document.removeEventListener("keydown", handleEscape);
    }

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", handleEscape);
      document.body.style.overflow = prevOverflow;
    };
  }, [visible, onHide]);

  // ─── Plan reorder drag handlers (grip handle only) ───
  const handleDragStart = (index: number) => {
    setDragIndex(index);
  };

  const handleDragEnter = (index: number) => {
    if (itemDragState) return;
    dragCounter.current++;
    setDropIndex(index);
  };

  const handleDragLeave = () => {
    if (itemDragState) return;
    dragCounter.current--;
    if (dragCounter.current <= 0) {
      setDropIndex(null);
      dragCounter.current = 0;
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (itemDragState) return;
    e.preventDefault();
  };

  const handleDrop = (toIndex: number) => {
    if (itemDragState) return;
    if (dragIndex !== null && dragIndex !== toIndex) {
      onReorderPlanInstances(dragIndex, toIndex);
    }
    setDragIndex(null);
    setDropIndex(null);
    dragCounter.current = 0;
  };

  const handleDragEnd = () => {
    setDragIndex(null);
    setDropIndex(null);
    dragCounter.current = 0;
  };

  // ─── Item swap drag handlers (swap dishes between plans) ───
  const handleItemDragStart = (
    e: React.DragEvent,
    planId: string,
    item: { instanceId: string; type: string }
  ) => {
    e.stopPropagation();
    setItemDragState({
      sourcePlanId: planId,
      itemInstanceId: item.instanceId,
      itemType: item.type,
    });
    e.dataTransfer.setData("text/plain", item.instanceId);
    e.dataTransfer.effectAllowed = "move";
    if (e.currentTarget instanceof HTMLElement) {
      e.currentTarget.style.opacity = "0.5";
    }
  };

  const handleItemDragEnd = (e: React.DragEvent) => {
    if (e.currentTarget instanceof HTMLElement) {
      e.currentTarget.style.opacity = "";
    }
    setItemDragState(null);
    setItemDropTarget(null);
  };

  const handleItemDragOver = (
    e: React.DragEvent,
    planId: string,
    category: string,
    itemInstanceId?: string
  ) => {
    if (!itemDragState) return;
    if (itemDragState.sourcePlanId === planId) return;
    if (itemDragState.itemType !== category) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    setItemDropTarget({ planId, category, itemInstanceId });
  };

  const handleItemDrop = (
    e: React.DragEvent,
    targetPlanId: string,
    category: string,
    targetItemInstanceId?: string
  ) => {
    e.preventDefault();
    e.stopPropagation();
    if (!itemDragState) return;
    if (itemDragState.sourcePlanId === targetPlanId) return;
    if (itemDragState.itemType !== category) return;
    onMoveItem(
      itemDragState.sourcePlanId,
      itemDragState.itemInstanceId,
      targetPlanId,
      targetItemInstanceId
    );
    setItemDragState(null);
    setItemDropTarget(null);
  };

  const canAcceptItemDrop = (planId: string, category: string) => {
    if (!itemDragState) return false;
    return (
      itemDragState.sourcePlanId !== planId &&
      itemDragState.itemType === category
    );
  };

  const isItemTarget = (
    planId: string,
    category: string,
    itemInstanceId?: string
  ) => {
    if (!itemDropTarget) return false;
    if (itemDropTarget.planId !== planId) return false;
    if (itemDropTarget.category !== category) return false;
    if (itemInstanceId)
      return itemDropTarget.itemInstanceId === itemInstanceId;
    return !itemDropTarget.itemInstanceId;
  };

  // Mobile reorder
  const handleMoveUp = (index: number) => {
    if (index > 0) onReorderPlanInstances(index, index - 1);
  };
  const handleMoveDown = (index: number) => {
    if (index < sortedInstances.length - 1)
      onReorderPlanInstances(index, index + 1);
  };

  // Fill this plan
  const handleFillPlan = (planId: string) => {
    onSetActivePlan(planId);
    onHide();
    setTimeout(() => {
      document
        .getElementById("dish-picker-section")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 200);
  };

  return (
    // Hidden once the exit slide ends: a panel parked off-screen still cast its
    // shadow onto the page and kept its buttons in the tab order.
    <div
      className={`fixed inset-0 z-50 ${visible ? "" : "pointer-events-none"} ${
        contentLive ? "" : "invisible"
      }`}
    >
      {/* Backdrop */}
      <div
        className={`absolute inset-0 bg-black/30 transition-opacity duration-200 ${
          visible ? "opacity-100" : "opacity-0"
        }`}
        onClick={onHide}
        aria-hidden="true"
      />

      {/* Panel */}
      <aside
        className={`absolute top-0 right-0 h-full w-full sm:w-[26rem] bg-brand-secondary shadow-2xl flex flex-col transition-transform duration-200 ease-out will-change-transform ${
          visible ? "translate-x-0" : "translate-x-full"
        }`}
        role="dialog"
        aria-modal="true"
        aria-label="Your order"
      >
        {/* ─── Header ─── */}
        <div className="flex items-center justify-between px-4 py-3 sm:px-5 sm:py-4 border-b border-brand-divider bg-white">
          <div className="flex items-center gap-3">
            <Package size={20} className="text-brand-primary" />
            <h2 className="font-arvo font-bold text-brand-text text-base sm:text-lg">
              Your Order
            </h2>
          </div>
          <div className="flex items-center gap-2.5">
            {totalMealPlans > 0 && (
              <span className="bg-brand-primary/10 text-brand-primary px-3 py-1 rounded-full font-poppins text-xs font-semibold tabular-nums">
                {totalMealPlans} {totalMealPlans === 1 ? "box" : "boxes"}
              </span>
            )}
            <button
              onClick={onHide}
              className="w-8 h-8 rounded-full bg-brand-secondary hover:bg-brand-divider flex items-center justify-center transition-colors"
              aria-label="Close"
            >
              <X size={16} className="text-brand-text" />
            </button>
          </div>
        </div>

        {/* ─── Progress Bar ─── */}
        {/* min.active also guards the width calc below against a divide-by-zero
            the moment an admin switches the minimum off (0). */}
        {!isCartEmpty && min.active && (
          <div className="px-4 py-2.5 sm:px-5 sm:py-3.5 bg-white border-b border-brand-divider">
            <div className="flex items-center justify-between mb-2">
              <span className="font-poppins text-xs text-brand-text/50">
                Minimum {min.minimum} lunch boxes
              </span>
              <span
                className={`font-poppins text-xs font-semibold px-2 py-0.5 rounded-full ${
                  min.met
                    ? "bg-green-100 text-green-700"
                    : "bg-brand-secondary text-brand-text/50"
                }`}
              >
                {totalMealPlans} / {min.minimum}
                {min.met && " \u2713"}
              </span>
            </div>
            <div className="h-1.5 bg-brand-divider/40 rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-500 ease-out ${
                  min.met ? "bg-green-500" : "bg-brand-primary"
                }`}
                style={{
                  width: `${Math.min(
                    100,
                    (totalMealPlans / min.minimum) * 100
                  )}%`,
                }}
              />
            </div>
          </div>
        )}

        {/* ─── View toggle (lg only — mobile is always Overview) ─── */}
        {!isCartEmpty && (
          <div className="hidden lg:block px-5 pt-4">
            <SummaryViewToggle value={view} onChange={setView} />
          </div>
        )}

        {/* ─── Content (scrollable) ─── */}
        <div
          className="flex-1 overflow-y-auto p-3 space-y-2.5 sm:p-5 sm:space-y-4"
          style={{ scrollbarWidth: "none" }}
        >
          {!contentLive ? null : isCartEmpty ? (
            /* ─── Empty State ─── */
            <div className="flex flex-col items-center justify-center h-full px-6 text-center">
              <div className="w-20 h-20 rounded-full bg-brand-primary/10 flex items-center justify-center mb-5">
                <ShoppingBag
                  size={32}
                  className="text-brand-primary/40"
                />
              </div>
              <h3 className="font-arvo font-bold text-brand-text text-lg mb-2">
                Your bag is empty
              </h3>
              <p className="font-poppins text-sm text-brand-text/40 leading-relaxed">
                Start by choosing a meal plan and picking your favorite
                dishes.
              </p>
            </div>
          ) : (
            <>
            {/* ─── Overview: one tile per distinct build ───
                Always the mobile view (box editing lives in the lunch-box
                sheet there); on lg it holds until Detailed is chosen. */}
            <div
              className={
                view === "detailed" ? "lg:hidden space-y-3" : "space-y-3"
              }
            >
              {groupPlanInstances(sortedInstances).map((group, _i, allGroups) => {
                // The minimum applies to a meal plan's TOTAL across its lines
                // (e.g. five "Standard Bento" builds), not to each line.
                const planIds = allGroups.filter((g) => g.type === group.type).flatMap((g) => g.ids);
                const planTotal = planIds.length;
                const floor = Math.max(1, min.minimum ?? 1);
                const setLineCount = (next: number) => {
                  if (!cartActions) return;
                  if (next > group.count) {
                    cartActions.addPlanCopies(group.sample.id, next - group.count);
                    return;
                  }
                  const left = planTotal - (group.count - next);
                  if (left > 0 && left < floor) {
                    setConfirmLine(group.sig); // would strand the plan below its minimum
                    return;
                  }
                  if (next === 0) {
                    offerUndo(`${group.type} ×${group.count}`, {
                      planInstances: cartActions.removePlanGroup(group.ids),
                    });
                    return;
                  }
                  cartActions.removePlanGroup(group.ids.slice(next));
                };
                const limits = getMealPlanLimits(group.type);
                const unitPrice = getMealPlanPrice(group.type);
                const groupComplete = isPlanInstanceComplete(
                  group.sample,
                  limits
                );
                return (
                  <div
                    key={group.sig}
                    className={`bg-white rounded-2xl border shadow-sm pl-3.5 pr-2 py-2.5 sm:pl-4 sm:py-3 ${
                      groupComplete ? "border-green-300" : "border-brand-divider"
                    }`}
                  >
                    <div className="flex items-center gap-2">
                    <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1.5">
                      {groupComplete && (
                        <Check
                          size={13}
                          strokeWidth={3}
                          className="shrink-0 text-green-600"
                        />
                      )}
                      <span className="font-arvo font-bold text-sm text-brand-text min-w-0 truncate">
                        {group.type}
                      </span>
                      <span className="ml-auto shrink-0 font-poppins text-sm font-semibold text-brand-primary tabular-nums">
                        {pesoAmount(unitPrice * group.count)}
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
                            <span className="font-semibold tabular-nums">
                              {dish.qty}&times;{" "}
                            </span>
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
                    <p className="mt-1.5 font-poppins text-[0.7rem] text-brand-text/70 tabular-nums">
                      {pesoAmount(unitPrice)} each
                    </p>
                    </div>
                    {cartActions && (
                      <QtyStepper
                        count={group.count}
                        label={group.type}
                        onChange={setLineCount}
                      />
                    )}
                    </div>
                    {cartActions && confirmLine === group.sig && (
                      <div
                        role="group"
                        aria-label={`Confirm removing ${group.type}`}
                        className="mt-2 -mr-0.5 flex items-center gap-2 rounded-xl bg-red-50 pl-3 pr-1"
                      >
                        <span className="font-poppins text-xs text-red-800 min-w-0 leading-snug py-1.5">
                          Can&rsquo;t go below {floor} {group.type}. Remove all {planTotal} instead?
                        </span>
                        <button
                          type="button"
                          onClick={() => setConfirmLine(null)}
                          className="ml-auto shrink-0 min-h-11 px-3 rounded-lg font-poppins text-sm font-medium text-brand-text/70 hover:bg-white"
                        >
                          Keep
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            offerUndo(`all ${planTotal} ${group.type}`, {
                              planInstances: cartActions.removePlanGroup(planIds),
                            });
                            setConfirmLine(null);
                          }}
                          className="shrink-0 my-1 min-h-9 px-3 rounded-lg bg-red-600 font-poppins text-sm font-semibold text-white hover:bg-red-700 whitespace-nowrap"
                        >
                          Remove all
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* ─── Per-box editor (Detailed, lg and up) ───
                Skipped entirely in Overview — it was rendered with class
                "hidden" there, which is never visible at ANY breakpoint but
                still reconciled every box card on every change. */}
            {view === "detailed" && (
            <div className="hidden lg:block space-y-4">
            {sortedInstances.map((instance, index) => {
              const limits = getMealPlanLimits(instance.type);
              const instanceItems = instance.items;
              const isActive = activePlanInstanceId === instance.id;
              const isComplete = isPlanInstanceComplete(instance, limits);
              const instanceNum = instanceNumbers.get(instance.id) || 1;

              return (
                <div
                  key={instance.id}
                  onDragEnter={() => handleDragEnter(index)}
                  onDragLeave={handleDragLeave}
                  onDragOver={handleDragOver}
                  onDrop={() => handleDrop(index)}
                  className={`bg-white rounded-2xl border overflow-hidden shadow-sm transition-[border-color,box-shadow,opacity] ${
                    isActive
                      ? "ring-2 ring-brand-primary border-brand-primary shadow-brand-primary/10"
                      : isComplete
                        ? "border-green-300"
                        : "border-brand-divider"
                  } ${
                    dragIndex === index ? "opacity-50" : ""
                  } ${
                    dropIndex === index && dragIndex !== index
                      ? "border-dashed border-2 border-brand-primary"
                      : ""
                  }`}
                >
                  {/* Card Header */}
                  <div className="p-4 flex items-center gap-2">
                    {/* Drag handle / mobile arrows */}
                    {isTouch ? (
                      <div className="flex flex-col gap-0.5 shrink-0">
                        <button
                          onClick={() => handleMoveUp(index)}
                          disabled={index === 0}
                          className="w-6 h-5 flex items-center justify-center rounded hover:bg-brand-secondary disabled:opacity-20 transition-colors"
                          aria-label="Move up"
                        >
                          <ChevronUp size={12} />
                        </button>
                        <button
                          onClick={() => handleMoveDown(index)}
                          disabled={index === sortedInstances.length - 1}
                          className="w-6 h-5 flex items-center justify-center rounded hover:bg-brand-secondary disabled:opacity-20 transition-colors"
                          aria-label="Move down"
                        >
                          <ChevronDown size={12} />
                        </button>
                      </div>
                    ) : (
                      <div
                        draggable
                        onDragStart={() => handleDragStart(index)}
                        onDragEnd={handleDragEnd}
                        className="cursor-grab active:cursor-grabbing shrink-0 text-brand-text/25 hover:text-brand-text/50 transition-colors"
                      >
                        <GripVertical size={16} />
                      </div>
                    )}

                    <CompositionIcons
                      slots={limits}
                      size={15}
                      className="shrink-0"
                    />
                    <div className="flex-1 min-w-0">
                      <h3 className="font-arvo font-bold text-brand-text text-sm leading-tight">
                        #{instanceNum} {instance.type}
                      </h3>
                      <span className="font-poppins text-sm font-semibold text-brand-primary">
                        {pesoAmount(getMealPlanPrice(instance.type))}
                      </span>
                    </div>

                    {/* Active badge */}
                    {isActive && (
                      <span className="px-2 py-0.5 rounded-full bg-brand-primary/10 text-brand-primary font-poppins text-[0.6rem] font-semibold uppercase tracking-wider shrink-0">
                        Filling
                      </span>
                    )}

                    <button
                      onClick={() => onRemovePlanInstance(instance.id)}
                      className="w-8 h-8 rounded-full bg-brand-secondary hover:bg-red-50 flex items-center justify-center transition-colors group shrink-0"
                      aria-label={`Remove #${instanceNum} ${instance.type}`}
                    >
                      <Trash2
                        size={14}
                        className="text-brand-text/30 group-hover:text-red-500 transition-colors"
                      />
                    </button>
                  </div>

                  {/* Category Sections */}
                  <div className="border-t border-brand-divider">
                    {CATEGORY_META.map(
                      ({ type: catType, label }) => {
                        const categoryItems = instanceItems.filter(
                          (item) => item.type === catType
                        );
                        const limit = limits[catType] || 0;
                        if (limit === 0) return null;
                        const catComplete =
                          categoryItems.length >= limit;

                        return (
                          <div
                            key={catType}
                            className="px-4 py-3 border-b border-brand-divider/50 last:border-b-0"
                          >
                            {/* Category Header */}
                            <div className="flex items-center justify-between mb-2">
                              <div className="flex items-center gap-1.5">
                                <SlotIcon slot={catType} size={13} />
                                <span className="font-poppins text-[0.65rem] font-semibold text-brand-text/50 uppercase tracking-wider">
                                  {label}
                                </span>
                              </div>
                              <span
                                className={`font-poppins text-[0.65rem] font-semibold px-2 py-0.5 rounded-full ${
                                  catComplete
                                    ? "bg-green-100 text-green-700"
                                    : "bg-brand-secondary text-brand-text/40"
                                }`}
                              >
                                {categoryItems.length}/{limit}
                                {catComplete && " \u2713"}
                              </span>
                            </div>

                            {/* Filled Items — draggable between plans */}
                            <div className="space-y-1.5">
                              {categoryItems.map((item) => {
                                const isDragging =
                                  itemDragState?.itemInstanceId ===
                                  item.instanceId;
                                const isSwapTarget = isItemTarget(
                                  instance.id,
                                  catType,
                                  item.instanceId
                                );
                                const isValidDrop = canAcceptItemDrop(
                                  instance.id,
                                  catType
                                );

                                return (
                                  <div
                                    key={item.instanceId}
                                    draggable={!isTouch}
                                    onDragStart={(e) =>
                                      handleItemDragStart(e, instance.id, item)
                                    }
                                    onDragEnd={handleItemDragEnd}
                                    onDragOver={
                                      isValidDrop
                                        ? (e) => {
                                            e.stopPropagation();
                                            handleItemDragOver(
                                              e,
                                              instance.id,
                                              catType,
                                              item.instanceId
                                            );
                                          }
                                        : undefined
                                    }
                                    onDrop={
                                      isValidDrop
                                        ? (e) => {
                                            e.stopPropagation();
                                            handleItemDrop(
                                              e,
                                              instance.id,
                                              catType,
                                              item.instanceId
                                            );
                                          }
                                        : undefined
                                    }
                                    className={`flex items-center gap-2.5 p-2 rounded-xl transition-[background-color,opacity,transform,box-shadow] duration-150 ${
                                      isDragging
                                        ? "opacity-40 scale-95 bg-brand-secondary/50"
                                        : isSwapTarget
                                          ? "bg-brand-accent/10 ring-2 ring-brand-accent shadow-md scale-[1.02]"
                                          : "bg-brand-secondary/50"
                                    } ${!isTouch && sortedInstances.length > 1 ? "cursor-grab active:cursor-grabbing" : ""}`}
                                    title={
                                      sortedInstances.length > 1
                                        ? `${item.name} — drag to swap`
                                        : item.name
                                    }
                                  >
                                    <div className="w-9 h-9 rounded-lg overflow-hidden shrink-0 border border-brand-divider/50 pointer-events-none">
                                      <img
                                        src={thumbUrl(item.image) || FALLBACK_IMAGE}
                                        data-full={item.image}
                                        onError={onImgError}
                                        alt={item.name}
                                        className="w-full h-full object-cover"
                                      />
                                    </div>
                                    <span className="font-poppins text-sm text-brand-text flex-1 min-w-0 truncate capitalize pointer-events-none">
                                      {item.name}
                                    </span>
                                    <button
                                      onClick={() =>
                                        onAssignedItemRemove(item.instanceId)
                                      }
                                      className="w-6 h-6 rounded-full flex items-center justify-center hover:bg-red-50 transition-colors group shrink-0"
                                      aria-label={`Remove ${item.name}`}
                                    >
                                      <X
                                        size={12}
                                        className="text-brand-text/25 group-hover:text-red-500 transition-colors"
                                      />
                                    </button>
                                  </div>
                                );
                              })}

                              {/* Empty Slots — drop targets */}
                              {Array.from({
                                length: Math.max(
                                  0,
                                  limit - categoryItems.length
                                ),
                              }).map((_, i) => {
                                const isValidDrop = canAcceptItemDrop(
                                  instance.id,
                                  catType
                                );
                                const isSlotTarget =
                                  isValidDrop &&
                                  isItemTarget(instance.id, catType) &&
                                  !itemDropTarget?.itemInstanceId;

                                return (
                                  <div
                                    key={`empty-${catType}-${instance.id}-${i}`}
                                    onDragOver={
                                      isValidDrop
                                        ? (e) => {
                                            e.stopPropagation();
                                            handleItemDragOver(
                                              e,
                                              instance.id,
                                              catType
                                            );
                                          }
                                        : undefined
                                    }
                                    onDrop={
                                      isValidDrop
                                        ? (e) => {
                                            e.stopPropagation();
                                            handleItemDrop(
                                              e,
                                              instance.id,
                                              catType
                                            );
                                          }
                                        : undefined
                                    }
                                    className={`flex items-center gap-2.5 p-2 rounded-xl border border-dashed transition-[border-color,background-color] duration-150 ${
                                      isSlotTarget
                                        ? "border-brand-accent bg-brand-accent/10"
                                        : isValidDrop
                                          ? "border-brand-primary/30 bg-brand-primary/5"
                                          : "border-brand-divider"
                                    }`}
                                  >
                                    <div
                                      className={`w-9 h-9 rounded-lg border border-dashed flex items-center justify-center ${
                                        isSlotTarget
                                          ? "border-brand-accent bg-brand-accent/10"
                                          : "border-brand-divider bg-brand-secondary/30"
                                      }`}
                                    >
                                      <Plus
                                        size={12}
                                        className={
                                          isSlotTarget
                                            ? "text-brand-accent"
                                            : "text-brand-divider"
                                        }
                                      />
                                    </div>
                                    <span className="font-poppins text-xs text-brand-text/25 italic">
                                      Choose a{" "}
                                      {label.toLowerCase()}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        );
                      }
                    )}
                  </div>

                  {/* "Fill this plan" button */}
                  {!isComplete && (
                    <div className="px-4 pb-3 pt-1">
                      <button
                        onClick={() => handleFillPlan(instance.id)}
                        className={`w-full flex items-center justify-center gap-2 py-2 rounded-lg font-poppins text-xs font-semibold transition-all ${
                          isActive
                            ? "bg-brand-primary/10 text-brand-primary"
                            : "bg-brand-secondary hover:bg-brand-primary/10 text-brand-text/50 hover:text-brand-primary"
                        }`}
                      >
                        <Crosshair size={13} />
                        {isActive ? "Currently filling" : "Fill this plan"}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}

            {/* Drag hint */}
            {sortedInstances.length > 1 &&
              sortedInstances.some((pi) => pi.items.length > 0) && (
                <p className="font-poppins text-[0.6rem] text-brand-text/30 text-center mt-1 italic">
                  Drag dishes between boxes to rearrange
                </p>
              )}
            </div>
            )}

            {/* Extras — à la carte, not boxes; one tile, both views */}
            {extras.length > 0 && (
              <div className="bg-white rounded-2xl border border-brand-divider shadow-sm px-4 py-3">
                <div className="flex items-center gap-2 mb-1.5">
                  <span className="font-arvo font-bold text-sm text-brand-text">
                    Extras
                  </span>
                  <span className="ml-auto shrink-0 font-poppins text-sm font-semibold text-brand-primary tabular-nums">
                    {pesoAmount(extras.reduce((sum, e) => sum + e.price * e.qty, 0))}
                  </span>
                </div>
                {extras.map((e) => (
                  <div key={e.menuItemId} className="flex items-center gap-1.5 py-0.5 min-w-0">
                    <div className="w-5 h-5 rounded overflow-hidden shrink-0 border border-brand-divider/50">
                      <img
                        src={thumbUrl(e.image) || FALLBACK_IMAGE}
                        data-full={e.image}
                        onError={onImgError}
                        alt=""
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <span className="font-poppins text-xs text-brand-text truncate">
                      <span className="font-semibold tabular-nums">{e.qty}&times; </span>
                      {e.name}
                      <span className="text-brand-text/40"> @ {pesoAmount(e.price)}</span>
                    </span>
                    <span className="ml-auto shrink-0 font-poppins text-xs text-brand-text/60 tabular-nums">
                      {pesoAmount(e.price * e.qty)}
                    </span>
                    {cartActions && (
                      <button
                        type="button"
                        onClick={() =>
                          offerUndo(`${e.qty}× ${e.name}`, { extras: cartActions.removeExtraLine(e.menuItemId) })
                        }
                        className="-my-2 -mr-2 w-11 h-11 rounded-full flex items-center justify-center shrink-0 hover:bg-red-50 active:bg-red-100 transition-colors group/rm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/40"
                        aria-label={`Remove ${e.name}`}
                      >
                        <X size={14} className="text-brand-text/40 group-hover/rm:text-red-500 transition-colors" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
            </>
          )}
        </div>

        {/* ─── Undo bar (shows even if the cart is now empty) ─── */}
        {undo && (
          <div
            role="status"
            aria-live="polite"
            className="mx-5 mb-3 flex items-center gap-3 rounded-xl bg-brand-text text-white px-4 py-2.5 shadow-lg"
          >
            <span className="font-poppins text-sm min-w-0 truncate">
              Removed <span className="font-semibold">{undo.label}</span>
            </span>
            <button
              type="button"
              onClick={handleUndo}
              className="ml-auto shrink-0 inline-flex items-center gap-1.5 min-h-11 px-3 -my-1.5 -mr-2 rounded-lg font-poppins text-sm font-semibold text-brand-secondary hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
            >
              <RotateCcw size={14} />
              Undo
            </button>
          </div>
        )}

        {/* ─── Footer ─── */}
        {!isCartEmpty && (
          <div className="px-4 pt-3 pb-1.5 sm:px-5 border-t border-brand-divider bg-white">
            {/* Row 1 — the total and the one action that matters, side by side
                (thumb-reach), instead of four stacked full-width rows. */}
            <div className="flex items-center gap-3">
            <div className="shrink-0 leading-tight">
              <span className="block font-poppins text-[0.7rem] text-brand-text/50">
                Subtotal
              </span>
              <span className="font-arvo font-bold text-lg text-brand-primary tabular-nums">
                {pesoAmount(calculateTotalPrice())}
              </span>
            </div>

            <button
              // Stays clickable in the error case so it can double as retry.
              disabled={!canCheckout && !settingsError}
              onClick={() => {
                if (settingsError) {
                  retrySettings();
                  return;
                }
                if (canCheckout && onCheckout) {
                  onHide();
                  onCheckout();
                }
              }}
              className={`flex-1 min-w-0 min-h-11 flex items-center justify-center gap-2 px-3 py-2 rounded-xl font-poppins font-semibold text-sm leading-tight text-center transition-colors ${
                canCheckout
                  ? "bg-gradient-to-r from-brand-primary to-brand-accent text-white shadow-lg shadow-brand-primary/25 hover:shadow-xl hover:-translate-y-0.5 active:scale-[0.98]"
                  : settingsError
                    ? "bg-amber-100 text-amber-800 cursor-pointer hover:bg-amber-200"
                    : "bg-brand-divider text-brand-text/40 cursor-not-allowed"
              }`}
            >
              {settingsError ? (
                <>
                  <AlertCircle size={16} />
                  Couldn&rsquo;t check order rules — retry
                </>
              ) : !min.known ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  Checking order rules&hellip;
                </>
              ) : !min.met ? (
                <>
                  <AlertCircle size={16} />
                  Add {min.remaining} more{" "}
                  {min.remaining === 1 ? "box" : "boxes"}
                </>
              ) : dishMin.violations.length > 0 ? (
                <>
                  <AlertCircle size={16} />
                  {dishMin.violations.length === 1
                    ? `Add ${dishMin.violations[0].remaining} more ${dishMin.violations[0].name}`
                    : `${dishMin.violations.length} dishes below their minimum`}
                </>
              ) : !allBoxesFilled ? (
                <>
                  <AlertCircle size={16} />
                  Fill all lunch boxes first
                </>
              ) : (
                <>
                  <Check size={16} />
                  Proceed to Checkout
                  <ChevronRight size={16} />
                </>
              )}
            </button>
            </div>

            {/* Row 2 — secondary actions as quiet links; the Clear confirm
                takes this row's place while it's open. */}
            {cartActions && confirmClear ? (
              <div
                role="group"
                aria-label="Confirm clearing the order"
                className="mt-2 mb-1.5 flex items-center gap-2 rounded-xl bg-red-50 pl-3 pr-1"
              >
                <span className="font-poppins text-xs text-red-800 min-w-0">
                  {totalMealPlans === 1 ? "Remove your 1 box" : `Remove all ${totalMealPlans} boxes`}
                  {extras.length > 0 ? " and extras" : ""}?
                </span>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="ml-auto shrink-0 min-h-11 px-3 rounded-lg font-poppins text-sm font-medium text-brand-text/70 hover:bg-white"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const count = totalMealPlans;
                    offerUndo(count === 1 ? "your 1 box" : `all ${count} boxes`, cartActions.clearOrder());
                    setConfirmClear(false);
                  }}
                  className="shrink-0 my-1 min-h-9 px-4 rounded-lg bg-red-600 font-poppins text-sm font-semibold text-white hover:bg-red-700"
                >
                  Clear
                </button>
              </div>
            ) : (
              <div className="mt-0.5 flex items-center justify-between">
                <button
                  type="button"
                  onClick={onHide}
                  className="-ml-2 min-h-11 px-2 inline-flex items-center gap-1 rounded-lg font-poppins text-sm font-medium text-brand-primary hover:bg-brand-primary/5 transition-colors"
                >
                  <ChevronLeft size={16} />
                  Continue Shopping
                </button>
                {cartActions && (
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    className="-mr-2 min-h-11 px-2 inline-flex items-center gap-1.5 rounded-lg font-poppins text-sm text-brand-text/50 hover:text-red-600 transition-colors"
                  >
                    <Trash2 size={14} />
                    Clear order
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  );
};

export default ShoppingBagSidebar;
