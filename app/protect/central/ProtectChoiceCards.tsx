import standard from "@/app/dashboard/plans/plans.module.css";
import styles from "../protect.module.css";

type Option = { value: string; title: string; price: string; detail: string };

export function ProtectChoiceCards({ name, legend, options, allowNone = false, noneLabel = "Não incluir neste pedido", defaultValue = "" }: {
  name: string;
  legend: string;
  options: Option[];
  allowNone?: boolean;
  noneLabel?: string;
  defaultValue?: string;
}) {
  return (
    <fieldset className={styles.choiceFieldset}>
      <legend>{legend}</legend>
      <div className={styles.choiceGrid}>
        {options.map(option => (
          <label key={option.value} className={styles.choiceLabel}>
            <input type="radio" name={name} value={option.value} defaultChecked={option.value === defaultValue} required={!allowNone} className={styles.choiceInput} />
            <span className={`${standard.planButton} ${styles.choiceCard}`}>
              <span className={styles.choiceTop}><strong>{option.title}</strong><span className={styles.choiceMark} aria-hidden="true" /></span>
              <strong className={styles.choicePrice}>{option.price}</strong>
              <small>{option.detail}</small>
              <span className={styles.choiceAction}><span className={styles.choiceSelect}>Selecionar</span><span className={styles.choiceSelected}>Selecionado</span></span>
            </span>
          </label>
        ))}
        {allowNone && <label className={`${styles.choiceLabel} ${styles.choiceNone}`}>
          <input type="radio" name={name} value="" defaultChecked={defaultValue === ""} className={styles.choiceInput} />
          <span className={styles.choiceNoneCard}><span className={styles.choiceMark} aria-hidden="true" />{noneLabel}</span>
        </label>}
      </div>
    </fieldset>
  );
}
