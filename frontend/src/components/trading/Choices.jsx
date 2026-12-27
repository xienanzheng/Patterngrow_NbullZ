import { FOCUS } from '../../utils/ui';

/** Two or more answers of which one is chosen. */
export default function Choices({ legend, name, options, value, onChange, columns = 'grid-cols-2' }) {
  return (
    <fieldset>
      <legend className="mb-1 text-xs text-zinc-400">{legend}</legend>
      <div className={`grid gap-3 ${columns}`}>
        {options.map((option) => (
          <label key={option.value} className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm sm:min-h-9 ${value === option.value ? 'border-amber-400 text-zinc-50' : 'border-zinc-700 text-zinc-200'}`}>
            <input type="radio" name={name} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} className={`h-4 w-4 shrink-0 accent-amber-400 ${FOCUS}`} />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
