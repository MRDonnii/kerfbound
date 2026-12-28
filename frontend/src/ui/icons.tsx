/** To overlappende firkanter, hvor det udfyldte er det, der bliver tilbage. */
const Overlap = ({ size = 16, fill, line }: { size?: number; fill: string; line: string }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinejoin="round" aria-hidden>
    <path d="M4 4h11v11H4z M9 9h11v11H9z" stroke="currentColor" strokeWidth={1} strokeDasharray="2 2" opacity={0.6} />
    <path d={fill} fill="currentColor" fillOpacity={0.35} stroke="none" fillRule="evenodd" />
    <path d={line} />
  </svg>
);
const both = 'M4 4h11v5h5v11H9v-5H4z';
const lower = 'M4 4h11v5H9v6H4z';
const shared = 'M9 9h6v6H9z';
const upper = 'M15 9h5v11H9v-5h6z';
export const UnionIcon = ({ size }: { size?: number }) => <Overlap size={size} fill={both} line={both} />;
export const SubtractIcon = ({ size }: { size?: number }) => <Overlap size={size} fill={lower} line={lower} />;
export const IntersectIcon = ({ size }: { size?: number }) => <Overlap size={size} fill={shared} line={shared} />;
export const ExcludeIcon = ({ size }: { size?: number }) => <Overlap size={size} fill={`${lower} ${upper}`} line={`${lower} ${upper}`} />;
