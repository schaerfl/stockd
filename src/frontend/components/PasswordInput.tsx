import { useState, InputHTMLAttributes } from "react";
import { EyeOpen, EyeClosed } from "../lib/ui-icons";
import { useI18n } from "../i18n/I18nContext";

type PasswordInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type">;

const defaultClassName = "input pr-12";

export default function PasswordInput({
  className = defaultClassName,
  ...props
}: PasswordInputProps) {
  const [show, setShow] = useState(false);
  const { t } = useI18n();

  return (
    <div className="relative">
      <input type={show ? "text" : "password"} className={className} {...props} />
      <button
        type="button"
        onClick={() => setShow((prev) => !prev)}
        aria-label={show ? t("common.hidePassword") : t("common.showPassword")}
        className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--color-label-2)] hover:text-[var(--color-label)] transition-colors"
        tabIndex={-1}
      >
        {show ? <EyeClosed size={20} /> : <EyeOpen size={20} />}
      </button>
    </div>
  );
}
