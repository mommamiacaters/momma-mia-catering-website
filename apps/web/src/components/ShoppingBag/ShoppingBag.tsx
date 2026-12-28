import React, { useEffect, useRef, useState } from "react";
import { ShoppingBag as ShoppingBagIcon } from "lucide-react";
import ShoppingBagSidebar, { type CartEditActions } from "../Sidebar/Sidebar";
import type {
  ExtraSelection,
  MealPlanType,
  PlanInstance,
} from "../../types";

interface ShoppingBagProps {
  isVisible?: boolean;
  planInstances: PlanInstance[];
  extras?: ExtraSelection[];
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
  /** Remove a build / an extra / everything, with Undo (cart drawer). */
  cartActions?: CartEditActions;
  /** This service's own order minimum; null = the store default applies. */
  categoryMinBoxes?: number | null;
  categoryMinDishQty?: number | null;
}

const ShoppingBag: React.FC<ShoppingBagProps> = ({
  isVisible = true,
  planInstances,
  extras = [],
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
  const [isShoppingBagOpen, setIsShoppingBagOpen] = useState(false);

  // Bumped whenever the count changes after mount; as the badge's key it replays
  // the pop. Zero means a fresh or restored cart, which arrives without one.
  const itemCount = getTotalMealPlanCount();
  const prevCount = useRef(itemCount);
  const [popKey, setPopKey] = useState(0);
  useEffect(() => {
    if (prevCount.current === itemCount) return;
    prevCount.current = itemCount;
    setPopKey((k) => k + 1);
  }, [itemCount]);

  if (!isVisible) return null;

  return (
    <>
      {/* Shopping Bag Button - Fixed Top Right */}
      <button
        id="bag-button"
        onClick={() => setIsShoppingBagOpen(!isShoppingBagOpen)}
        className="fixed top-6 right-6 z-40 group flex items-center gap-2.5 px-5 py-3 rounded-2xl bg-white border border-brand-divider text-brand-text shadow-lg hover:shadow-xl hover:-translate-y-0.5 transition-all font-poppins font-semibold text-sm"
        aria-label={`Shopping Bag with ${itemCount} items`}
      >
        <ShoppingBagIcon
          size={18}
          className="text-brand-primary transition-transform group-hover:scale-110"
        />
        <span className="hidden sm:inline">Your Order</span>
        {itemCount > 0 && (
          <span
            key={popKey}
            className={`bg-brand-primary text-white rounded-full min-w-[1.5rem] h-6 px-2 flex items-center justify-center text-xs font-bold tabular-nums ${
              popKey > 0 ? "motion-safe:animate-badge-pop" : ""
            }`}
          >
            {itemCount}
          </span>
        )}
      </button>

      {/* Shopping Bag Sidebar */}
      <ShoppingBagSidebar
        visible={isShoppingBagOpen}
        onHide={() => setIsShoppingBagOpen(false)}
        planInstances={planInstances}
        extras={extras}
        activePlanInstanceId={activePlanInstanceId}
        onSetActivePlan={onSetActivePlan}
        onRemovePlanInstance={onRemovePlanInstance}
        onReorderPlanInstances={onReorderPlanInstances}
        onAssignedItemRemove={onAssignedItemRemove}
        getMealPlanPrice={getMealPlanPrice}
        getMealPlanLimits={getMealPlanLimits}
        calculateTotalPrice={calculateTotalPrice}
        getTotalMealPlanCount={getTotalMealPlanCount}
        onMoveItem={onMoveItem}
        onCheckout={onCheckout}
        cartActions={cartActions}
        categoryMinBoxes={categoryMinBoxes}
        categoryMinDishQty={categoryMinDishQty}
      />
    </>
  );
};

export default ShoppingBag;
