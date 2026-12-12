import { useBudgetMenu } from '#components/budget/envelope/BudgetMenu';
import { useEnvelopeSheetValue } from '#components/budget/envelope/EnvelopeBudgetComponents';
import { BudgetMenuSheet } from '#components/mobile/budget/BudgetMenuSheet';
// [fork:mc D-017]
import { useOwnBudgetCurrencyMenu } from '#components/multi-currency/McBudgetCurrencies';
import type { Modal as ModalType } from '#modals/modalsSlice';
import { envelopeBudget } from '#spreadsheet/bindings';

type EnvelopeBudgetMenuModalProps = Extract<
  ModalType,
  { name: 'envelope-budget-menu' }
>['options'];

export function EnvelopeBudgetMenuModal({
  categoryId,
  month,
  onUpdateBudget,
  onCopyLastMonthAverage,
  onSetMonthsAverage,
  onApplyBudgetTemplate,
  onEditNotes,
}: EnvelopeBudgetMenuModalProps) {
  const budgeted = useEnvelopeSheetValue(
    envelopeBudget.catBudgeted(categoryId),
  );
  // [fork:mc D-017] The budget's currency
  const currencyMenu = useOwnBudgetCurrencyMenu(categoryId, month);
  const { items, onMenuSelect } = useBudgetMenu({
    onCopyLastMonthAverage,
    onSetMonthsAverage,
    onApplyBudgetTemplate,
    // [fork:mc D-017]
    currencyLabel: currencyMenu?.currencyLabel,
    onSetCurrency: currencyMenu?.onSetCurrency,
  });

  return (
    <BudgetMenuSheet
      name="envelope-budget-menu"
      categoryId={categoryId}
      month={month}
      budgeted={budgeted ?? 0}
      items={items}
      onMenuSelect={onMenuSelect}
      onUpdateBudget={onUpdateBudget}
      onEditNotes={onEditNotes}
      // [fork:mc D-017]
      budgetCurrencyLabel={
        currencyMenu?.isOwnCurrency ? currencyMenu.currencyLabel : undefined
      }
    />
  );
}
