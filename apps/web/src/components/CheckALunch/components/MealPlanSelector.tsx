import React from "react";
import { ArrowDown, Minus, Plus, Check } from "lucide-react";
import { MealPlanType, MealPlanOrder } from "../../../types";
import type { MealPlan } from "../../../services/menuService";
import { pesoAmount } from "../../../constants/orders";
import { CompositionIcons } from "../../ui/SlotIcons";

interface MealPlanSelectorProps {
  plans: MealPlan[];
  mealPlanOrders: MealPlanOrder[];
  onSelect: (type: MealPlanType) => void;
  onQuantityChange: (type: MealPlanType, quantity: number) => void;
  getPrice: (type: MealPlanType) => number;
  /** Bulk step for the ± buttons — this service's order minimum. */
  bulkStep?: number;
  /** Phones: jump past the remaining plans to the dish picker. */
  onPickDishes: () => void;
}

const MealPlanSelector: React.FC<MealPlanSelectorProps> = ({
  plans,
  mealPlanOrders,
  onSelect,
  onQuantityChange,
  getPrice,
  bulkStep = 10,
  onPickDishes,
}) => {
  // One press = one order-minimum's worth of boxes, matching the quantity a
  // fresh plan selection already starts at.
  const step = Math.max(1, bulkStep);
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-5">
      {plans.map((plan) => {
        const type = plan.name;
        const order = mealPlanOrders.find((o) => o.type === type);
        const isSelected = !!order;
        // A range plan can't quote one number, so it shows the span the dishes
        // span. Both figures come from the database view.
        const priceLabel =
          plan.pricingMode === "range"
            ? plan.minPrice === plan.maxPrice
              ? pesoAmount(plan.minPrice)
              : `${pesoAmount(plan.minPrice)} – ${pesoAmount(plan.maxPrice)}`
            : pesoAmount(getPrice(type));

        // Phones (< sm): a compact Grab-style row — the tall centred card
        // filled most of the screen per plan. sm and up keep the card below.
        const mobileRow = (
          <div
            className={`sm:hidden bg-white rounded-2xl px-4 py-3 ${
              isSelected ? "ring-2 ring-brand-primary shadow-md shadow-brand-primary/10" : "shadow-sm"
            }`}
          >
            <div className="flex items-center gap-3">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="font-arvo font-bold text-brand-text text-[0.95rem] leading-tight truncate">
                    {type}
                  </h3>
                  <CompositionIcons slots={plan.slots} size={14} />
                </div>
                {plan.description && (
                  <p className="font-poppins text-xs text-brand-text/50 truncate mt-0.5">
                    {plan.description}
                  </p>
                )}
                <p className="mt-1 font-poppins text-[0.95rem] font-bold text-brand-primary tabular-nums">
                  {priceLabel}
                  <span className="font-normal text-xs text-brand-text/40"> / box</span>
                </p>
              </div>
              {isSelected ? (
                <span
                  className="shrink-0 bg-brand-primary text-white rounded-full w-6 h-6 flex items-center justify-center"
                  aria-hidden="true"
                >
                  <Check size={12} strokeWidth={3} />
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => onSelect(type)}
                  aria-label={`Select This Plan: ${type}`}
                  className="shrink-0 min-h-11 px-4 rounded-full bg-brand-primary text-white font-poppins text-sm font-semibold active:scale-[0.97] transition-transform"
                >
                  Add
                </button>
              )}
            </div>
            {isSelected && (
              <div className="mt-2 flex items-center justify-end gap-1">
                {/* Small visuals, 44px hit areas (before: pseudo-element). */}
                <button
                  type="button"
                  onClick={() => onQuantityChange(type, Math.max(1, order!.quantity - step))}
                  disabled={order!.quantity <= 1}
                  className="relative before:absolute before:-inset-1.5 before:content-[''] h-8 px-2 rounded-lg bg-brand-secondary text-brand-text/70 font-poppins text-xs font-bold tabular-nums disabled:opacity-40"
                  aria-label={`Remove ${step} ${type} boxes`}
                >
                  −{step}
                </button>
                <button
                  type="button"
                  onClick={() => onQuantityChange(type, order!.quantity - 1)}
                  className="relative before:absolute before:-inset-1.5 before:content-[''] w-8 h-8 rounded-full bg-brand-divider flex items-center justify-center shrink-0"
                  aria-label={`Decrease ${type} quantity`}
                >
                  <Minus size={14} className="text-brand-text" />
                </button>
                <span className="font-poppins text-base font-bold text-brand-text min-w-[2.25rem] text-center tabular-nums">
                  {order!.quantity}
                </span>
                <button
                  type="button"
                  onClick={() => onQuantityChange(type, order!.quantity + 1)}
                  className="relative before:absolute before:-inset-1.5 before:content-[''] w-8 h-8 rounded-full bg-brand-primary text-white flex items-center justify-center shrink-0"
                  aria-label={`Increase ${type} quantity`}
                >
                  <Plus size={14} />
                </button>
                <button
                  type="button"
                  onClick={() => onQuantityChange(type, order!.quantity + step)}
                  className="relative before:absolute before:-inset-1.5 before:content-[''] h-8 px-2 rounded-lg bg-brand-primary/10 text-brand-primary font-poppins text-xs font-bold tabular-nums"
                  aria-label={`Add ${step} more ${type} boxes`}
                >
                  +{step}
                </button>
              </div>
            )}
            {isSelected && (
              <button
                type="button"
                onClick={onPickDishes}
                className="mt-3 w-full min-h-11 flex items-center justify-center gap-2 rounded-xl bg-brand-primary text-white font-poppins text-sm font-semibold active:scale-[0.98] transition-transform"
              >
                Pick your dishes
                <ArrowDown size={16} aria-hidden="true" />
              </button>
            )}
          </div>
        );

        return (
          <React.Fragment key={plan.id}>
          {mobileRow}
          <div
            className={`hidden sm:block relative bg-white rounded-2xl overflow-hidden transition-all duration-300 ${
              isSelected
                ? "ring-2 ring-brand-primary shadow-xl shadow-brand-primary/15"
                : "shadow-md hover:shadow-xl hover:-translate-y-1"
            }`}
          >
            {isSelected && (
              <div className="absolute top-3 right-3 z-10 bg-brand-primary text-white rounded-full w-7 h-7 flex items-center justify-center shadow-lg">
                <Check size={14} strokeWidth={3} />
              </div>
            )}

            <div
              // Inset: the card clips anything drawn outside it.
              className="p-6 text-center rounded-2xl focus-visible:-outline-offset-4"
              role="button"
              tabIndex={0}
              aria-label={`${type} meal plan - ${plan.description ?? ""} - ${priceLabel} per box`}
              onClick={() => !isSelected && onSelect(type)}
              onKeyDown={(e) => {
                if ((e.key === "Enter" || e.key === " ") && !isSelected) {
                  e.preventDefault();
                  onSelect(type);
                }
              }}
            >
              <div className="mb-3 flex justify-center">
                <CompositionIcons slots={plan.slots} size={26} />
              </div>

              <h3 className="font-arvo font-bold text-brand-text text-xl mb-1">
                {type}
              </h3>

              <p className="font-poppins text-sm text-brand-text/50 mb-4 min-h-[2.5rem]">
                {plan.description}
              </p>

              <div className="mb-5">
                <span className="font-arvo font-bold text-brand-primary text-2xl">
                  {priceLabel}
                </span>
                <span className="font-poppins text-sm text-brand-text/40 ml-1">
                  / box
                </span>
              </div>

              {isSelected ? (
                <div
                  className="flex items-center gap-1.5 justify-center"
                  onClick={(e) => e.stopPropagation()}
                >
                  {/* Bulk steps floor at 1 rather than 0: dropping to 0 deletes
                      every box of this plan along with the dishes assigned to
                      them, which is too destructive for a one-tap control.
                      Removal stays on the single − button. */}
                  <button
                    onClick={() =>
                      onQuantityChange(type, Math.max(1, order!.quantity - step))
                    }
                    disabled={order!.quantity <= 1}
                    className="h-10 px-2 rounded-lg bg-brand-secondary text-brand-text/70 font-poppins text-xs font-bold tabular-nums hover:bg-brand-divider disabled:opacity-40 disabled:cursor-not-allowed enabled:cursor-pointer transition-colors"
                    aria-label={`Remove ${step} ${type} boxes`}
                  >
                    −{step}
                  </button>
                  <button
                    onClick={() => onQuantityChange(type, order!.quantity - 1)}
                    className="w-10 h-10 rounded-full bg-brand-divider hover:bg-brand-text/20 flex items-center justify-center transition-colors cursor-pointer shrink-0"
                    aria-label={`Decrease ${type} quantity`}
                  >
                    <Minus size={16} className="text-brand-text" />
                  </button>
                  <span className="font-poppins text-xl font-bold text-brand-text min-w-[2.25rem] text-center tabular-nums">
                    {order!.quantity}
                  </span>
                  <button
                    onClick={() => onQuantityChange(type, order!.quantity + 1)}
                    className="w-10 h-10 rounded-full bg-brand-primary hover:bg-brand-primary/80 text-white flex items-center justify-center transition-colors shadow-md shadow-brand-primary/20 cursor-pointer shrink-0"
                    aria-label={`Increase ${type} quantity`}
                  >
                    <Plus size={16} />
                  </button>
                  <button
                    onClick={() => onQuantityChange(type, order!.quantity + step)}
                    className="h-10 px-2 rounded-lg bg-brand-primary/10 text-brand-primary font-poppins text-xs font-bold tabular-nums hover:bg-brand-primary/20 transition-colors cursor-pointer"
                    aria-label={`Add ${step} more ${type} boxes`}
                  >
                    +{step}
                  </button>
                </div>
              ) : (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelect(type);
                  }}
                  className="w-full py-3 rounded-xl bg-brand-primary hover:bg-brand-primary/90 text-white font-poppins font-semibold transition-all hover:shadow-lg hover:shadow-brand-primary/20 active:scale-[0.98]"
                >
                  Select This Plan
                </button>
              )}
            </div>
          </div>
          </React.Fragment>
        );
      })}
    </div>
  );
};

export default MealPlanSelector;
