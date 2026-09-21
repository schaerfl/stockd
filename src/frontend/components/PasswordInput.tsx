import { useState, InputHTMLAttributes } from "react";
import { Eye, EyeOff } from "lucide-react";
import { useI18n } from "../i18n/I18nContext";

type PasswordInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type">;

const defaultClassName =
  "w-full p-3 pr-12 rounded-xl bg-warm-100 border-1.5 border-transparent text-forest-500 focus:border-forest-500 focus:bg-white outline-none";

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
        className="absolute right-3 top-1/2 -translate-y-1/2 text-forest-500/50 hover:text-forest-500 transition-colors"
        tabIndex={-1}
      >
        {show ? <EyeOff size={20} /> : <Eye size={20} />}
      </button>
    </div>
  );
}
