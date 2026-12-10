import { CategorySkipOption, SponsorSourceType, SponsorTime } from "../types";

export interface LocalModelPolicyConfig {
    enableLocalDetect: boolean;
    localDetectCategories: readonly string[];
}

export function isLocalModelSegment(segment: Pick<SponsorTime, "source"> | null | undefined): boolean {
    return segment?.source === SponsorSourceType.LocalModel;
}

/**
 * The user's category option for a model segment, before the automatic-skip cap.
 * Disabled unless the feature and this model category are enabled.
 */
export function localModelCategoryOption(category: string, categoryOption: CategorySkipOption | undefined,
    config: LocalModelPolicyConfig): CategorySkipOption {
    if (!config.enableLocalDetect || !config.localDetectCategories.includes(category)) return CategorySkipOption.Disabled;
    return categoryOption ?? CategorySkipOption.Disabled;
}

/** Only non-guarded sponsor segments may follow an automatic category option. */
export function isLocalModelAutoCapped(segment: Pick<SponsorTime, "category" | "localModel">): boolean {
    return segment.category !== "sponsor" || !!segment.localModel?.fullVideoGuard;
}

/** Effective option: capped categories and full-video segments turn AutoSkip into ManualSkip. */
export function localModelSkipOption(segment: Pick<SponsorTime, "category" | "localModel">,
    categoryOption: CategorySkipOption | undefined, config: LocalModelPolicyConfig): CategorySkipOption {
    const option = localModelCategoryOption(segment.category, categoryOption, config);
    return option === CategorySkipOption.AutoSkip && isLocalModelAutoCapped(segment) ? CategorySkipOption.ManualSkip : option;
}
