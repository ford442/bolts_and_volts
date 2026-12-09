import type { LevelIssueSummary } from '../../lib/levelValidator';

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Dev builds: what the validator found in the loaded level (the details are in the console). */
const LevelIssuesBanner = ({ issues }: { issues: LevelIssueSummary }) => (
  <div role="status" className={`game-panel game-issues${issues.errors > 0 ? ' game-issues--error' : ''}`}>
    <div className="game-issues__title">
      Level loaded with {plural(issues.errors, 'error')}, {plural(issues.warnings, 'warning')} — see console
    </div>
    {issues.first && <div className="game-issues__first">{issues.first}</div>}
  </div>
);

export default LevelIssuesBanner;
