import { Card } from './Card';
import { HorizonChoices } from './PredictionForm';
import { StrategyChoice } from './SettingsDrawer';
import { SECOND_OPINION_NAME } from '../utils/secondOpinion';
import { BUTTON, FOCUS } from '../utils/ui';

const NOTE = 'mt-1 text-xs leading-relaxed text-zinc-400';

/** `problem` says why the account does not keep these, or is null, and `kept` is true once it is known to keep them. */
export default function PreferencesCard({ preferences, problem, kept, onChange, onOpenSettings }) {
  const { horizonDays, secondOpinion, strategy } = preferences;
  return (
    <Card title="Your preferences">
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-3">
        <div>
          <HorizonChoices label="How far to look ahead" value={horizonDays} onChange={(days) => onChange({ horizonDays: days })} />
          <p className={NOTE}>For the figures of your stocks, and where a new call starts.</p>
        </div>
        <div>
          <label className="flex min-h-10 cursor-pointer items-center gap-3 text-sm text-zinc-200">
            <input type="checkbox" checked={secondOpinion} onChange={() => onChange({ secondOpinion: !secondOpinion })} className={`h-4 w-4 accent-amber-400 ${FOCUS}`} />
            {SECOND_OPINION_NAME}
          </label>
          <p className={NOTE}>Shown with your stocks here, and with the chart and the forecast of each stock.</p>
        </div>
        <div>
          <StrategyChoice value={strategy} onChange={(value) => onChange({ strategy: value })} />
          <button type="button" aria-haspopup="dialog" onClick={onOpenSettings} className={`mt-3 ${BUTTON}`}>Score weights in Settings</button>
        </div>
      </div>
      <p role="status" className={`mt-3 text-xs leading-relaxed ${problem ? 'text-amber-200' : 'text-zinc-400'}`}>
        {problem ?? (kept ? 'These are kept in your account, for every browser you sign in with.' : '')}
      </p>
    </Card>
  );
}
