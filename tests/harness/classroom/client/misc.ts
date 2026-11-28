/** Stand-ins for server actions the classroom shell imports but the scenarios never use. */
export const getPuzzleBankAction = async () => ({ success: true, data: { puzzles: [], total: 0 } });
export const fetchCurriculumHierarchyAction = async () => ({ success: true, data: [] });
export const getAllHomeworkChaptersAction = async () => ({ success: true, data: [] });
export const useRouter = () => ({ push() {}, replace() {}, refresh() {}, back() {}, prefetch() {} });
export const usePathname = () => '/classroom/harness';
export const useSearchParams = () => new URLSearchParams(location.search);
export const updateClassAction = async () => ({ success: true });
