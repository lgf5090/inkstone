import { fuzzyMatch, matchesReading } from '../../lib/fuzzy'
import { getLocale, getLocaleResources, localizedTexts, t, type MessageKey } from '../../lib/i18n'
import { LINTER_RULE_SEARCH_ENTRIES } from '../../lib/linter/rule-search-index'
import { SECTION_LABEL_KEYS, type SettingsSection } from './sections'

export type SettingsSearchEntry = {
  section: SettingsSection
  titleKey: MessageKey
  detailKey?: MessageKey
  termKeys?: MessageKey[]
}

export type SettingsSearchHit = {
  entry: SettingsSearchEntry
  title: string
  detail: string
  score: number
  ranges: [number, number][]
}

export const SETTINGS_SEARCH_INDEX: SettingsSearchEntry[] = [
  { section: 'appearance', titleKey: 'settings.interface_language', termKeys: ['settings.simplified_chinese', 'settings.english'] },
  { section: 'appearance', titleKey: 'settings.theme', termKeys: ['settings.light', 'settings.dark', 'settings.system'] },
  { section: 'appearance', titleKey: 'settings.accent_color', termKeys: ['settings.accent.cinnabar', 'settings.accent.indigo', 'settings.accent.celadon', 'settings.accent.amber', 'settings.accent.terracotta', 'settings.accent.wisteria', 'settings.accent.graphite'] },
  { section: 'appearance', titleKey: 'settings.background_color', termKeys: ['settings.background_paper', 'settings.background_white'] },
  { section: 'appearance', titleKey: 'settings.interface_density', termKeys: ['settings.comfortable', 'settings.compact'] },
  { section: 'appearance', titleKey: 'settings.year_grid_columns', detailKey: 'settings.year_grid_columns_desc', termKeys: ['settings.year_grid_columns_auto', 'settings.year_grid_columns_three', 'settings.year_grid_columns_four'] },
  { section: 'appearance', titleKey: 'settings.calendar_display', termKeys: ['settings.calendar_lunar', 'settings.calendar_festivals', 'settings.calendar_week_start', 'settings.calendar_week_numbers', 'settings.calendar_today_card', 'settings.calendar_streak', 'settings.calendar_weekend', 'settings.calendar_adjacent'] },
  { section: 'appearance', titleKey: 'settings.calendar_lunar', detailKey: 'settings.calendar_lunar_desc', termKeys: ['settings.calendar_toggle_auto', 'settings.calendar_toggle_on', 'settings.calendar_toggle_off'] },
  { section: 'appearance', titleKey: 'settings.calendar_festivals', detailKey: 'settings.calendar_festivals_desc', termKeys: ['settings.calendar_toggle_auto', 'settings.calendar_toggle_on', 'settings.calendar_toggle_off'] },
  { section: 'appearance', titleKey: 'settings.calendar_week_start', detailKey: 'settings.calendar_week_start_desc', termKeys: ['settings.calendar_toggle_auto'] },
  { section: 'appearance', titleKey: 'settings.calendar_week_numbers', detailKey: 'settings.calendar_week_numbers_desc' },
  { section: 'appearance', titleKey: 'settings.calendar_today_card', detailKey: 'settings.calendar_today_card_desc' },
  { section: 'appearance', titleKey: 'settings.calendar_streak', detailKey: 'settings.calendar_streak_desc' },
  { section: 'appearance', titleKey: 'settings.calendar_weekend', detailKey: 'settings.calendar_weekend_desc' },
  { section: 'appearance', titleKey: 'settings.calendar_adjacent', detailKey: 'settings.calendar_adjacent_desc' },
  { section: 'appearance', titleKey: 'settings.body_font', termKeys: ['common.sans_serif', 'settings.serif'] },
  { section: 'appearance', titleKey: 'settings.body_text_size' },
  { section: 'appearance', titleKey: 'settings.line_height' },
  { section: 'appearance', titleKey: 'settings.content_width', termKeys: ['settings.narrow', 'settings.standard', 'settings.wide', 'settings.full'] },
  { section: 'appearance', titleKey: 'settings.preview_typography', termKeys: ['settings.body_font', 'settings.body_text_size', 'settings.line_height', 'settings.content_width'] },
















  { section: 'rss', titleKey: 'rss.settings.refresh', detailKey: 'rss.settings.refresh_hint', termKeys: ['rss.settings.refresh_off', 'rss.settings.refresh_minutes', 'rss.settings.refresh_hours'] },
  { section: 'rss', titleKey: 'rss.settings.default_filter', termKeys: ['rss.filter_all', 'rss.filter_unread', 'rss.filter_starred'] },
  { section: 'rss', titleKey: 'rss.settings.sort', detailKey: 'rss.settings.sort_desc', termKeys: ['rss.sort_newest', 'rss.sort_oldest', 'rss.sort_source'] },
  { section: 'rss', titleKey: 'rss.settings.density', detailKey: 'rss.settings.density_desc', termKeys: ['rss.settings.density_comfortable', 'rss.settings.density_compact'] },
  { section: 'rss', titleKey: 'rss.settings.mark_read_scroll', detailKey: 'rss.settings.mark_read_scroll_desc' },
  { section: 'rss', titleKey: 'rss.settings.keyboard_shortcuts', detailKey: 'rss.settings.keyboard_shortcuts_desc' },
  { section: 'rss', titleKey: 'rss.settings.mark_read', detailKey: 'rss.settings.mark_read_desc' },
  { section: 'rss', titleKey: 'rss.settings.thumbnails', detailKey: 'rss.settings.thumbnails_desc' },
  { section: 'rss', titleKey: 'rss.settings.images', detailKey: 'rss.settings.images_desc', termKeys: ['rss.settings.images_relay', 'rss.settings.images_direct', 'rss.settings.images_off'] },
  { section: 'rss', titleKey: 'rss.theme', detailKey: 'rss.theme_desc', termKeys: ['rss.theme_auto', 'rss.theme_light', 'rss.theme_paper', 'rss.theme_sage', 'rss.theme_mist', 'rss.theme_dark', 'rss.theme_black'] },
  { section: 'rss', titleKey: 'rss.font', termKeys: ['rss.font_ui', 'rss.font_serif', 'rss.font_sans', 'rss.font_songti', 'rss.font_kaiti', 'rss.font_fangsong', 'rss.font_mono', 'rss.font_custom'] },
  { section: 'rss', titleKey: 'rss.custom_font', detailKey: 'rss.custom_font_desc' },
  { section: 'rss', titleKey: 'rss.list_width' },
  { section: 'rss', titleKey: 'rss.font_size' },
  { section: 'rss', titleKey: 'rss.line_height' },
  { section: 'rss', titleKey: 'rss.measure' },
  { section: 'rss', titleKey: 'rss.settings.article_folder', detailKey: 'rss.settings.article_folder_desc' },
  { section: 'rss', titleKey: 'rss.settings.daily_note', detailKey: 'rss.settings.daily_note_desc' },
  { section: 'rss', titleKey: 'rss.ai.settings', detailKey: 'rss.ai.settings_hint', termKeys: ['rss.ai.model_active', 'rss.ai.legacy_key'] },
  { section: 'rss', titleKey: 'rss.ai.account_model', detailKey: 'rss.ai.model_none' },
  { section: 'rss', titleKey: 'rss.ai.language', termKeys: ['rss.ai.language_source', 'rss.ai.language_interface'] },
  { section: 'rss', titleKey: 'rss.settings.cache', detailKey: 'rss.settings.clear_cache_confirm', termKeys: ['rss.settings.clear_cache', 'rss.storage.clear_bodies', 'rss.storage.feeds', 'rss.storage.articles_n', 'rss.storage.limit'] },
  { section: 'rss', titleKey: 'rss.storage.images', detailKey: 'rss.storage.images_desc' },
  { section: 'queries', titleKey: 'settings.dataview_enabled', detailKey: 'settings.dataview_enabled_desc' },
  { section: 'queries', titleKey: 'settings.dataview_inline_fields', detailKey: 'settings.dataview_inline_fields_desc' },
  { section: 'queries', titleKey: 'settings.dataview_inline_queries', detailKey: 'settings.dataview_inline_queries_desc' },
  { section: 'queries', titleKey: 'settings.dataview_js', detailKey: 'settings.dataview_js_desc' },
  { section: 'queries', titleKey: 'settings.dataview_live_refresh', detailKey: 'settings.dataview_live_refresh_desc' },
  { section: 'queries', titleKey: 'settings.dataview_error_details', detailKey: 'settings.dataview_error_details_desc' },
  { section: 'queries', titleKey: 'settings.dataview_archived', detailKey: 'settings.dataview_archived_desc' },
  { section: 'queries', titleKey: 'settings.dataview_task_completion', detailKey: 'settings.dataview_task_completion_desc' },
  { section: 'queries', titleKey: 'settings.dataview_task_completion_emoji', detailKey: 'settings.dataview_task_completion_emoji_desc' },
  { section: 'queries', titleKey: 'settings.dataview_task_completion_field', detailKey: 'settings.dataview_task_completion_field_desc' },
  { section: 'queries', titleKey: 'settings.dataview_task_completion_format', detailKey: 'settings.dataview_task_completion_format_desc' },
  { section: 'queries', titleKey: 'settings.dataview_task_recursive', detailKey: 'settings.dataview_task_recursive_desc' },
  { section: 'queries', titleKey: 'settings.dataview_inline_live', detailKey: 'settings.dataview_inline_live_desc' },
  { section: 'queries', titleKey: 'settings.dataview_inline_codeblocks', detailKey: 'settings.dataview_inline_codeblocks_desc' },
  { section: 'queries', titleKey: 'settings.dataview_inline_js', detailKey: 'settings.dataview_inline_js_desc', termKeys: ['settings.dataview_inline_js_prefix'] },
  { section: 'queries', titleKey: 'settings.dataview_inline_js_prefix', detailKey: 'settings.dataview_inline_js_prefix_desc' },
  { section: 'queries', titleKey: 'settings.dataview_result_count', detailKey: 'settings.dataview_result_count_desc' },
  { section: 'queries', titleKey: 'settings.dataview_empty_warning', detailKey: 'settings.dataview_empty_warning_desc' },
  { section: 'queries', titleKey: 'settings.dataview_table_id', detailKey: 'settings.dataview_table_id_desc', termKeys: ['settings.dataview_table_group'] },
  { section: 'queries', titleKey: 'settings.dataview_table_group', detailKey: 'settings.dataview_table_group_desc' },
  { section: 'queries', titleKey: 'settings.dataview_recursion', detailKey: 'settings.dataview_recursion_desc' },
  { section: 'queries', titleKey: 'settings.dataview_export_html', detailKey: 'settings.dataview_export_html_desc' },
  { section: 'tasks', titleKey: 'settings.tasks_global_filter', detailKey: 'settings.tasks_global_filter_desc' },
  { section: 'tasks', titleKey: 'settings.tasks_statuses', detailKey: 'settings.tasks_statuses_desc', termKeys: ['settings.tasks_status_add', 'settings.tasks_status_delete'] },
  { section: 'tasks', titleKey: 'settings.tasks_set_cancelled_date', detailKey: 'settings.tasks_set_cancelled_date_desc' },
  { section: 'tasks', titleKey: 'settings.tasks_set_created_date', detailKey: 'settings.tasks_set_created_date_desc' },
  { section: 'tasks', titleKey: 'settings.tasks_recurrence_on_next_line', detailKey: 'settings.tasks_recurrence_on_next_line_desc' },
  { section: 'tasks', titleKey: 'settings.tasks_default_hidden', detailKey: 'settings.tasks_default_hidden_desc' },
  { section: 'tasks', titleKey: 'settings.tasks_suggest_min_match', detailKey: 'settings.tasks_suggest_min_match_desc' },
  { section: 'tasks', titleKey: 'settings.tasks_suggest_max_items', detailKey: 'settings.tasks_suggest_max_items_desc' },
  { section: 'queries', titleKey: 'settings.dataview_null', detailKey: 'settings.dataview_null_desc' },
  { section: 'queries', titleKey: 'settings.dataview_date_format', detailKey: 'settings.dataview_date_format_desc', termKeys: ['settings.dataview_datetime_format'] },
  { section: 'queries', titleKey: 'settings.dataview_datetime_format', detailKey: 'settings.dataview_datetime_format_desc' },
  { section: 'queries', titleKey: 'settings.dataview_duration_format', termKeys: ['settings.dataview_duration_long', 'settings.dataview_duration_short', 'settings.dataview_duration_tiny'] },
  { section: 'queries', titleKey: 'settings.dataview_max_rows', detailKey: 'settings.dataview_max_rows_desc' },
  { section: 'queries', titleKey: 'settings.dataview_body_limit', detailKey: 'settings.dataview_body_limit_desc' },
  { section: 'queries', titleKey: 'settings.dataview_index', detailKey: 'settings.dataview_index_desc', termKeys: ['settings.dataview_index_rerun'] },
  { section: 'queries', titleKey: 'settings.dataview_saved', detailKey: 'settings.dataview_saved_desc', termKeys: ['settings.dataview_saved_add', 'settings.dataview_saved_run', 'settings.dataview_saved_delete'] },

  { section: 'editor', titleKey: 'settings.editor_font', termKeys: ['settings.monospace', 'common.sans_serif'] },
  { section: 'editor', titleKey: 'settings.todo_tag', detailKey: 'settings.todo_tag_hint' },
  { section: 'editor', titleKey: 'settings.editor_font_size' },
  { section: 'editor', titleKey: 'settings.show_line_numbers' },
  { section: 'editor', titleKey: 'settings.show_toolbar' },
  { section: 'editor', titleKey: 'settings.spellcheck' },
  { section: 'editor', titleKey: 'settings.typewriter_mode', detailKey: 'settings.keep_the_cursor_line_centered_on_screen' },
  { section: 'editor', titleKey: 'settings.focus_mode', detailKey: 'settings.fade_content_outside_the_current_paragraph' },
  { section: 'editor', titleKey: 'settings.scroll_sync', detailKey: 'settings.keep_the_editor_and_preview_scrolled_together' },
  { section: 'editor', titleKey: 'settings.math', detailKey: 'settings.render_and_using_katex' },
  { section: 'editor', titleKey: 'settings.diagram', detailKey: 'settings.render_mermaid_code_blocks_into_flowcharts' },
  { section: 'editor', titleKey: 'settings.chart', detailKey: 'settings.render_chart_fences_as_charts' },
  { section: 'editor', titleKey: 'settings.remote_images', detailKey: 'settings.remote_images_description' },
  { section: 'editor', titleKey: 'settings.collapse_long_code_blocks', detailKey: 'settings.collapse_long_code_blocks_description' },
  { section: 'editor', titleKey: 'settings.code_format_button', detailKey: 'settings.code_format_button_description' },
  { section: 'editor', titleKey: 'settings.json_view', detailKey: 'settings.json_view_description', termKeys: ['preview.json_view_tree', 'preview.json_view_map', 'preview.json_view_source'] },
  { section: 'editor', titleKey: 'settings.json_fold', detailKey: 'settings.json_fold_description', termKeys: ['preview.json_fold', 'preview.json_fold_all'] },
  { section: 'editor', titleKey: 'settings.json_editable', detailKey: 'settings.json_editable_description', termKeys: ['preview.json_add', 'preview.json_delete'] },
  { section: 'editor', titleKey: 'settings.json_tolerant', detailKey: 'settings.json_tolerant_description', termKeys: ['preview.json_tolerant'] },
  { section: 'editor', titleKey: 'settings.table_bubble_menu', detailKey: 'settings.table_bubble_menu_description', termKeys: ['contextmenu.table_align', 'contextmenu.table_insert_row_above', 'contextmenu.table_insert_col_left', 'preview.table_bubble_edit_cell'] },
  { section: 'editor', titleKey: 'settings.media_toolbar', detailKey: 'settings.media_toolbar_description', termKeys: ['workspace.media_layout', 'preview.media_settings', 'preview.media_wrap', 'preview.media_width'] },
  { section: 'editor', titleKey: 'settings.media_auto_bundle', detailKey: 'settings.media_auto_bundle_description', termKeys: ['workspace.media_layout', 'settings.media_default_wrap'] },
  { section: 'editor', titleKey: 'settings.media_default_wrap', detailKey: 'settings.media_default_wrap_description', termKeys: ['preview.media_wrap_left', 'preview.media_wrap_none', 'workspace.media_layout'] },
  { section: 'editor', titleKey: 'settings.code_format_keyword_case', termKeys: ['settings.code_format_upper', 'settings.code_format_lower', 'settings.code_format_keep'] },
  { section: 'editor', titleKey: 'settings.code_block_collapse_after', termKeys: ['settings.lines'] },
  { section: 'editor', titleKey: 'settings.show_outline_by_default' },
  { section: 'editor', titleKey: 'settings.outline_display_mode', detailKey: 'settings.outline_display_mode_desc', termKeys: ['settings.outline_sidebar', 'settings.outline_floating_always', 'settings.outline_floating_hover', 'settings.outline_floating_circle'] },
  { section: 'editor', titleKey: 'settings.outline_default_level', detailKey: 'settings.outline_default_level_description' },
  { section: 'editor', titleKey: 'settings.outline_show_progress' },
  { section: 'editor', titleKey: 'settings.outline_auto_expand', detailKey: 'settings.outline_auto_expand_description', termKeys: ['settings.outline_auto_expand_off', 'settings.outline_auto_expand_ancestors'] },
  { section: 'editor', titleKey: 'settings.outline_tooltip_side', termKeys: ['settings.outline_tooltip_left', 'settings.outline_tooltip_right'] },
  { section: 'editor', titleKey: 'settings.outline_truncate_length', detailKey: 'settings.outline_truncate_length_description' },
  { section: 'editor', titleKey: 'settings.outline_show_reading_time', detailKey: 'settings.outline_show_reading_time_description' },
  { section: 'editor', titleKey: 'settings.outline_reading_speed', detailKey: 'settings.outline_reading_speed_description' },
  { section: 'editor', titleKey: 'settings.outline_text_direction', detailKey: 'settings.outline_text_direction_description', termKeys: ['settings.outline_text_direction_system', 'settings.outline_text_direction_text'] },
  { section: 'editor', titleKey: 'settings.outline_hover_peek', detailKey: 'settings.outline_hover_peek_description' },
  { section: 'editor', titleKey: 'settings.outline_markdown_labels', detailKey: 'settings.outline_markdown_labels_description' },
  { section: 'editor', titleKey: 'settings.outline_drag_edits', detailKey: 'settings.outline_drag_edits_description' },
  { section: 'editor', titleKey: 'settings.outline_keep_search', detailKey: 'settings.outline_keep_search_description' },
  { section: 'editor', titleKey: 'settings.outline_locate_by_cursor', detailKey: 'settings.outline_locate_by_cursor_description' },
  { section: 'editor', titleKey: 'settings.link_hover_preview', detailKey: 'settings.link_hover_preview_description' },
  { section: 'editor', titleKey: 'settings.link_hover_links', detailKey: 'settings.link_hover_links_description', termKeys: ['preview.link_kind_web', 'preview.link_copy_address', 'preview.link_open_new_tab'] },
  { section: 'editor', titleKey: 'settings.context_menu', detailKey: 'settings.context_menu_description' },
  { section: 'editor', titleKey: 'settings.context_menu_toolbar', detailKey: 'settings.context_menu_toolbar_description' },
  { section: 'editor', titleKey: 'settings.context_menu_search', detailKey: 'settings.context_menu_search_description' },
  { section: 'editor', titleKey: 'settings.link_hover_delay' },
  { section: 'editor', titleKey: 'settings.link_editor_group', termKeys: ['settings.link_editor', 'workspace.link_editor'] },
  { section: 'editor', titleKey: 'settings.link_editor', detailKey: 'settings.link_editor_description' },
  { section: 'editor', titleKey: 'settings.link_editor_trigger', detailKey: 'settings.link_editor_trigger_description', termKeys: ['settings.link_editor_trigger_click', 'settings.link_editor_trigger_double_click'] },
  { section: 'editor', titleKey: 'settings.link_editor_modifier', detailKey: 'settings.link_editor_modifier_description', termKeys: ['settings.link_editor_modifier_none', 'settings.link_editor_modifier_ctrl', 'settings.link_editor_modifier_alt', 'settings.link_editor_modifier_shift'] },
  { section: 'editor', titleKey: 'settings.link_editor_suggest', detailKey: 'settings.link_editor_suggest_description' },
  { section: 'editor', titleKey: 'settings.link_editor_sync_alias', detailKey: 'settings.link_editor_sync_alias_description' },
  { section: 'editor', titleKey: 'settings.link_editor_alias_mode', termKeys: ['settings.link_editor_alias_heading', 'settings.link_editor_alias_note_then_heading', 'settings.link_editor_alias_heading_then_note'] },
  { section: 'editor', titleKey: 'settings.link_editor_alias_separator', detailKey: 'settings.link_editor_alias_separator_description' },
  { section: 'editor', titleKey: 'settings.link_editor_quick_select', detailKey: 'settings.link_editor_quick_select_description' },
  { section: 'editor', titleKey: 'settings.link_editor_validate', detailKey: 'settings.link_editor_validate_description' },
  { section: 'editor', titleKey: 'settings.link_editor_keeps_text', detailKey: 'settings.link_editor_keeps_text_description' },
  { section: 'editor', titleKey: 'settings.link_editor_embed_toggle', detailKey: 'settings.link_editor_embed_toggle_description' },
  { section: 'editor', titleKey: 'settings.link_editor_pad_new', detailKey: 'settings.link_editor_pad_new_description' },
  { section: 'editor', titleKey: 'settings.paste_link_group', termKeys: ['settings.paste_link', 'command.paste_as_link'] },
  { section: 'editor', titleKey: 'settings.note_link_path_format', detailKey: 'settings.note_link_path_format_description', termKeys: ['settings.note_link_path_shortest', 'settings.note_link_path_relative', 'settings.note_link_path_full'] },
  { section: 'editor', titleKey: 'settings.note_link_shape', detailKey: 'settings.note_link_shape_description', termKeys: ['settings.note_link_shape_wiki', 'settings.note_link_shape_markdown'] },
  { section: 'editor', titleKey: 'settings.paste_link', detailKey: 'settings.paste_link_description' },
  { section: 'editor', titleKey: 'settings.paste_link_nothing', detailKey: 'settings.paste_link_nothing_description', termKeys: ['settings.paste_link_nothing_plain', 'settings.paste_link_nothing_word', 'settings.paste_link_nothing_inline', 'settings.paste_link_nothing_bare'] },
  { section: 'editor', titleKey: 'settings.paste_link_reverse', detailKey: 'settings.paste_link_reverse_description' },
  { section: 'editor', titleKey: 'settings.paste_link_image', detailKey: 'settings.paste_link_image_description' },
  { section: 'editor', titleKey: 'settings.paste_link_bare_address', detailKey: 'settings.paste_link_bare_address_description' },
  { section: 'editor', titleKey: 'settings.paste_link_internal_note', detailKey: 'settings.paste_link_internal_note_description' },
  { section: 'editor', titleKey: 'settings.paste_link_retarget', detailKey: 'settings.paste_link_retarget_description' },
  { section: 'editor', titleKey: 'settings.outliner_group', termKeys: ['settings.outliner'] },
  { section: 'editor', titleKey: 'settings.outliner', detailKey: 'settings.outliner_hint', termKeys: ['settings.outliner_enter', 'settings.outliner_tab', 'settings.outliner_drag', 'settings.outliner_guides'] },
  { section: 'editor', titleKey: 'settings.outliner_enter', detailKey: 'settings.outliner_enter_hint' },
  { section: 'editor', titleKey: 'settings.outliner_shift_enter', detailKey: 'settings.outliner_shift_enter_hint' },
  { section: 'editor', titleKey: 'settings.outliner_tab', detailKey: 'settings.outliner_tab_hint' },
  { section: 'editor', titleKey: 'settings.outliner_cursor', detailKey: 'settings.outliner_cursor_hint', termKeys: ['settings.outliner_cursor_never', 'settings.outliner_cursor_bullet', 'settings.outliner_cursor_bullet_and_checkbox'] },
  { section: 'editor', titleKey: 'settings.outliner_select_all', detailKey: 'settings.outliner_select_all_hint' },
  { section: 'editor', titleKey: 'settings.outliner_move_keys', detailKey: 'settings.outliner_move_keys_hint', termKeys: ['command.move_list_up', 'command.move_list_down'] },
  { section: 'editor', titleKey: 'settings.outliner_fold_keys', detailKey: 'settings.outliner_fold_keys_hint', termKeys: ['command.fold_list', 'command.unfold_list'] },
  { section: 'editor', titleKey: 'settings.outliner_guides', detailKey: 'settings.outliner_guides_hint' },
  { section: 'editor', titleKey: 'settings.outliner_guide_click', termKeys: ['settings.outliner_click_none', 'settings.outliner_click_fold'] },
  { section: 'editor', titleKey: 'settings.outliner_drag', detailKey: 'settings.outliner_drag_hint' },
  { section: 'editor', titleKey: 'settings.dragger', detailKey: 'settings.dragger_hint', termKeys: ['settings.dragger_group', 'dragger.change_type', 'dragger.delete_block'] },
  { section: 'editor', titleKey: 'settings.dragger_handles', termKeys: ['settings.dragger_handles_hover', 'settings.dragger_handles_always', 'settings.dragger_handles_hidden'] },
  { section: 'editor', titleKey: 'settings.dragger_handle_icon', termKeys: ['settings.dragger_icon_dot', 'settings.dragger_icon_grip_dots', 'settings.dragger_icon_grip_lines', 'settings.dragger_icon_square', 'settings.dragger_icon_custom'] },
  { section: 'editor', titleKey: 'settings.dragger_handle_glyph', detailKey: 'settings.dragger_handle_glyph_hint' },
  { section: 'editor', titleKey: 'settings.dragger_handle_size' },
  { section: 'editor', titleKey: 'settings.dragger_handle_offset', detailKey: 'settings.dragger_handle_offset_hint' },
  { section: 'editor', titleKey: 'settings.dragger_handle_side', termKeys: ['settings.dragger_side_left', 'settings.dragger_side_right'] },
  { section: 'editor', titleKey: 'settings.dragger_handle_color', termKeys: ['settings.dragger_color_theme', 'settings.dragger_color_custom'] },
  { section: 'editor', titleKey: 'settings.dragger_indicator_color' },
  { section: 'editor', titleKey: 'settings.dragger_highlight' },
  { section: 'editor', titleKey: 'settings.dragger_selection_style', termKeys: ['settings.dragger_style_outline', 'settings.dragger_style_subtle', 'settings.dragger_style_filled'] },
  { section: 'editor', titleKey: 'settings.dragger_multi_select', detailKey: 'settings.dragger_multi_select_hint' },
  { section: 'editor', titleKey: 'settings.dragger_multi_select_ms', detailKey: 'settings.dragger_multi_select_ms_hint' },
  { section: 'editor', titleKey: 'settings.dragger_menu_order', detailKey: 'settings.dragger_menu_order_hint', termKeys: ['settings.dragger_menu_group', 'settings.dragger_menu_default', 'dragger.paragraph', 'dragger.heading', 'dragger.list', 'dragger.quote', 'dragger.callout', 'dragger.code_block', 'dragger.math_block'] },
  { section: 'editor', titleKey: 'settings.dragger_block_styles', detailKey: 'settings.dragger_block_styles_hint', termKeys: ['settings.dragger_style_add', 'settings.dragger_style_template_field', 'settings.dragger_style_prefix_field', 'settings.dragger_style_variables_field'] },
  { section: 'editor', titleKey: 'settings.dragger_auto_scroll', detailKey: 'settings.dragger_auto_scroll_hint', termKeys: ['settings.dragger_auto_scroll_edge', 'settings.dragger_auto_scroll_speed'] },
  { section: 'editor', titleKey: 'settings.dragger_auto_scroll_edge' },
  { section: 'editor', titleKey: 'settings.dragger_auto_scroll_speed' },
  { section: 'editor', titleKey: 'settings.dragger_mobile_arm_ms', detailKey: 'settings.dragger_mobile_arm_ms_hint' },
  { section: 'editor', titleKey: 'settings.dragger_exit_after_drop' },
  { section: 'editor', titleKey: 'settings.dragger_drag_mode_button', detailKey: 'settings.dragger_drag_mode_button_hint', termKeys: ['dragger.drag_mode'] },
  { section: 'editor', titleKey: 'settings.dragger_move_keys', detailKey: 'settings.dragger_move_keys_hint', termKeys: ['command.move_block_up', 'command.move_block_down'] },
  { section: 'editor', titleKey: 'settings.dragger_mobile_text_drag', detailKey: 'settings.dragger_mobile_text_drag_hint', termKeys: ['settings.dragger_mobile_arm_ms', 'settings.dragger_exit_after_drop', 'dragger.drag_mode'] },
  { section: 'editor', titleKey: 'settings.link_preview_length', termKeys: ['settings.characters'] },
  { section: 'editor', titleKey: 'settings.presentation_slide_list', detailKey: 'settings.presentation_slide_list_description', termKeys: ['workspace.presentation_mode', 'workspace.presentation_slides'] },
  { section: 'editor', titleKey: 'settings.presentation_chart_animation', detailKey: 'settings.presentation_chart_animation_description', termKeys: ['workspace.presentation_mode', 'settings.chart'] },
  { section: 'editor', titleKey: 'settings.presentation_auto_hide', detailKey: 'settings.presentation_auto_hide_description', termKeys: ['workspace.presentation_mode', 'workspace.presentation_fullscreen'] },
  { section: 'editor', titleKey: 'settings.floating_window_size', detailKey: 'settings.floating_window_size_description', termKeys: ['settings.floating_window_small', 'settings.floating_window_medium', 'settings.floating_window_large', 'settings.floating_window_custom'] },
  { section: 'editor', titleKey: 'settings.floating_window_width' },
  { section: 'editor', titleKey: 'settings.floating_window_height' },
  { section: 'editor', titleKey: 'settings.autosave_delay', detailKey: 'settings.delay_before_uploading_after_you_stop_typing_shorter_makes_more_requests' },
  { section: 'editor', titleKey: 'settings.indent_width', termKeys: ['settings.lines'] },
  { section: 'editor', titleKey: 'settings.writing_mode', termKeys: ['settings.typewriter_mode', 'settings.focus_mode'] },
  { section: 'editor', titleKey: 'settings.emoji_button', detailKey: 'settings.emoji_button_description', termKeys: ['emoji.insert', 'emoji.picker'] },
  { section: 'editor', titleKey: 'settings.emoji_insert_format', detailKey: 'settings.emoji_insert_format_description', termKeys: ['settings.emoji_insert_native', 'settings.emoji_insert_shortcode', 'emoji.picker'] },
  { section: 'editor', titleKey: 'settings.emoji_skin_tone', detailKey: 'settings.emoji_skin_tone_description', termKeys: ['emoji.tone.default', 'emoji.tone.light', 'emoji.tone.dark', 'emoji.skin_tone'] },
  { section: 'editor', titleKey: 'settings.emoji_shortcodes', detailKey: 'settings.emoji_shortcodes_description', termKeys: ['common.preview', 'emoji.picker'] },
  { section: 'editor', titleKey: 'settings.emoji_recent', detailKey: 'settings.emoji_recent_description', termKeys: ['common.clear', 'emoji.recent'] },

  { section: 'notes', titleKey: 'settings.new_note_template', detailKey: 'settings.new_note_template_description', termKeys: ['settings.restore_default_template', 'settings.new_note_template_characters', 'settings.new_notes'] },
  { section: 'notes', titleKey: 'settings.new_note_template_preview', termKeys: ['settings.template_preview_title', 'settings.template_preview_folder', 'settings.template_preview_tag', 'settings.template_preview_context'] },
  { section: 'notes', titleKey: 'settings.title_sync', termKeys: ['settings.sync_title_to_frontmatter', 'settings.sync_frontmatter_title'] },
  { section: 'notes', titleKey: 'settings.sync_title_to_frontmatter', detailKey: 'settings.sync_title_to_frontmatter_desc' },
  { section: 'notes', titleKey: 'settings.sync_frontmatter_title', detailKey: 'settings.sync_frontmatter_title_desc' },
  { section: 'notes', titleKey: 'settings.version_retention', detailKey: 'settings.version_retention_desc' },
  { section: 'notes', titleKey: 'settings.trash_retention', detailKey: 'settings.trash_retention_desc', termKeys: ['settings.trash_retention_never'] },
  { section: 'notes', titleKey: 'settings.local_snapshot_interval', detailKey: 'settings.local_snapshot_interval_desc' },
  { section: 'notes', titleKey: 'settings.local_snapshot_retention', detailKey: 'settings.local_snapshot_retention_desc' },
  { section: 'notes', titleKey: 'settings.offline_attachment_quota', detailKey: 'settings.offline_attachment_quota_desc', termKeys: ['settings.offline_attachment_quota_value'] },
  { section: 'notes', titleKey: 'notelock.settings_title', detailKey: 'notelock.settings_desc' },

  { section: 'search', titleKey: 'settings.omnisearch_enabled', detailKey: 'settings.omnisearch_enabled_desc', termKeys: ['settings.search_ribbon_button', 'settings.search_rebuild', 'settings.search_clear_cache'] },
  { section: 'search', titleKey: 'settings.search_ribbon_button', detailKey: 'settings.search_ribbon_button_desc' },
  { section: 'search', titleKey: 'settings.search_show_previous', detailKey: 'settings.search_show_previous_desc', termKeys: ['settings.search_clear_cache'] },
  { section: 'search', titleKey: 'settings.search_use_cache', detailKey: 'settings.search_use_cache_desc' },
  { section: 'search', titleKey: 'settings.search_pdf_ocr', detailKey: 'settings.search_pdf_ocr_desc' },
  { section: 'search', titleKey: 'settings.search_max_notes', detailKey: 'settings.search_max_notes_desc' },
  { section: 'search', titleKey: 'settings.search_max_chars', detailKey: 'settings.search_max_chars_desc' },
  { section: 'search', titleKey: 'settings.search_storage', detailKey: 'settings.search_storage_desc' },
  { section: 'search', titleKey: 'settings.search_rebuild', detailKey: 'settings.search_rebuild_desc' },
  { section: 'search', titleKey: 'settings.search_clear_cache', detailKey: 'settings.search_clear_cache_desc' },
  { section: 'search', titleKey: 'settings.search_fuzziness', detailKey: 'settings.search_fuzziness_desc', termKeys: ['settings.search_fuzzy_exact', 'settings.search_fuzzy_medium', 'settings.search_fuzzy_loose'] },
  { section: 'search', titleKey: 'settings.search_simple', detailKey: 'settings.search_simple_desc' },
  { section: 'search', titleKey: 'settings.search_ignore_diacritics', detailKey: 'settings.search_ignore_diacritics_desc' },
  { section: 'search', titleKey: 'settings.search_cjk_bigrams', detailKey: 'settings.search_cjk_bigrams_desc' },
  { section: 'search', titleKey: 'settings.search_pinyin', detailKey: 'settings.search_pinyin_desc' },
  { section: 'search', titleKey: 'settings.search_split_camel', detailKey: 'settings.search_split_camel_desc' },
  { section: 'search', titleKey: 'settings.search_hide_archived', detailKey: 'settings.search_hide_archived_desc' },
  { section: 'search', titleKey: 'settings.search_downranked', detailKey: 'settings.search_downranked_desc' },
  { section: 'search', titleKey: 'settings.search_recency', detailKey: 'settings.search_recency_desc', termKeys: ['settings.search_recency_off', 'settings.search_recency_day', 'settings.search_recency_week', 'settings.search_recency_month'] },
  { section: 'search', titleKey: 'settings.search_show_excerpt', detailKey: 'settings.search_show_excerpt_desc' },
  { section: 'search', titleKey: 'settings.search_plain_excerpt', detailKey: 'settings.search_plain_excerpt_desc' },
  { section: 'search', titleKey: 'settings.search_line_returns', detailKey: 'settings.search_line_returns_desc' },
  { section: 'search', titleKey: 'settings.search_max_results', detailKey: 'settings.search_max_results_desc' },
  { section: 'search', titleKey: 'settings.search_max_embeds', detailKey: 'settings.search_max_embeds_desc' },
  { section: 'search', titleKey: 'settings.search_create_button', detailKey: 'settings.search_create_button_desc' },
  { section: 'search', titleKey: 'settings.search_display_title', detailKey: 'settings.search_display_title_desc' },
  { section: 'search', titleKey: 'settings.search_weight_title' },
  { section: 'search', titleKey: 'settings.search_weight_folder' },
  { section: 'search', titleKey: 'settings.search_weight_h1' },
  { section: 'search', titleKey: 'settings.search_weight_h2' },
  { section: 'search', titleKey: 'settings.search_weight_h3' },
  { section: 'search', titleKey: 'settings.search_weight_tags' },
  { section: 'search', titleKey: 'settings.search_weight_properties', detailKey: 'settings.search_weight_properties_desc', termKeys: ['settings.search_weight_property_add'] },

  { section: 'properties', titleKey: 'settings.properties_enabled', detailKey: 'settings.properties_enabled_desc', termKeys: ['markdown.properties', 'properties.cover', 'properties.banner_remove', 'properties.icon'] },
  { section: 'properties', titleKey: 'settings.properties_quick_search', detailKey: 'settings.properties_quick_search_desc', termKeys: ['settings.quick_search_off', 'settings.quick_search_ctrl', 'settings.quick_search_alt', 'settings.quick_search_meta', 'properties.search_value'] },
  { section: 'properties', titleKey: 'settings.banner_property', detailKey: 'settings.decoration_property_desc' },
  { section: 'properties', titleKey: 'settings.icon_property', detailKey: 'settings.decoration_property_desc' },
  { section: 'properties', titleKey: 'settings.cover_properties', detailKey: 'settings.cover_properties_desc' },
  { section: 'properties', titleKey: 'settings.decoration_aux_names', detailKey: 'settings.decoration_aux_names_desc', termKeys: ['settings.cover_shape_property', 'settings.cover_position_property', 'settings.banner_position_property'] },
  { section: 'properties', titleKey: 'settings.cover_show', detailKey: 'settings.cover_show_desc' },
  { section: 'properties', titleKey: 'settings.cover_default_position', termKeys: ['properties.position_left', 'properties.position_right', 'properties.position_top', 'properties.position_bottom'] },
  { section: 'properties', titleKey: 'settings.cover_default_shape', termKeys: ['properties.shape_square', 'properties.shape_circle', 'properties.shape_vertical_cover', 'properties.shape_horizontal_cover'] },
  { section: 'properties', titleKey: 'settings.cover_widths', detailKey: 'settings.cover_widths_desc', termKeys: ['settings.cover_width_1', 'settings.cover_width_2', 'settings.cover_width_3'] },
  { section: 'properties', titleKey: 'settings.cover_max_height', detailKey: 'settings.cover_max_height_desc' },
  { section: 'properties', titleKey: 'settings.banner_show' },
  { section: 'properties', titleKey: 'settings.banner_height' },
  { section: 'properties', titleKey: 'settings.banner_fade', detailKey: 'settings.banner_fade_desc' },
  { section: 'properties', titleKey: 'settings.banner_default_focus', detailKey: 'settings.banner_default_focus_desc' },
  { section: 'properties', titleKey: 'settings.icon_show' },
  { section: 'properties', titleKey: 'settings.icon_size' },
  { section: 'properties', titleKey: 'settings.icon_in_title', detailKey: 'settings.icon_in_title_desc' },
  { section: 'properties', titleKey: 'settings.colored_values', detailKey: 'settings.colored_values_desc', termKeys: ['properties.pill_color', 'properties.text_color'] },
  { section: 'properties', titleKey: 'settings.date_formats', detailKey: 'settings.date_formats_desc' },
  { section: 'properties', titleKey: 'settings.date_format', detailKey: 'settings.date_format_hint' },
  { section: 'properties', titleKey: 'settings.date_time_format', detailKey: 'settings.date_format_hint' },
  { section: 'properties', titleKey: 'settings.relative_date_colors', detailKey: 'settings.relative_date_colors_desc', termKeys: ['settings.date_past_color', 'settings.date_present_color', 'settings.date_future_color'] },
  { section: 'properties', titleKey: 'settings.reveal_hidden_properties', detailKey: 'settings.reveal_hidden_properties_desc' },
  { section: 'properties', titleKey: 'settings.hide_all_empty', detailKey: 'settings.hide_all_empty_desc' },
  { section: 'properties', titleKey: 'settings.hidden_properties', detailKey: 'settings.hidden_properties_desc' },
  { section: 'properties', titleKey: 'settings.hidden_when_empty_properties', detailKey: 'settings.hidden_when_empty_properties_desc' },
  { section: 'properties', titleKey: 'settings.hide_properties_header', detailKey: 'settings.hide_properties_header_desc' },
  { section: 'properties', titleKey: 'settings.hide_add_property_button' },
  { section: 'properties', titleKey: 'settings.hide_block_when_all_hidden', detailKey: 'settings.hide_block_when_all_hidden_desc' },
  { section: 'properties', titleKey: 'settings.property_formats', detailKey: 'settings.property_formats_desc', termKeys: ['properties.format_add', 'properties.format_edit'] },
  { section: 'properties', titleKey: 'settings.property_progress', detailKey: 'settings.property_progress_desc', termKeys: ['settings.progress_bar_label', 'settings.progress_circle_label', 'settings.progress_max'] },
  { section: 'properties', titleKey: 'settings.property_options', detailKey: 'settings.property_options_desc', termKeys: ['properties.options_add', 'properties.options_edit'] },

  { section: 'backup', titleKey: 'settings.frequency', detailKey: 'settings.runs_from_cloudflare_cron_the_page_does_not_need_to_stay_open', termKeys: ['settings.manual', 'settings.hourly', 'settings.every_6_hours', 'settings.daily', 'settings.weekly', 'settings.monthly', 'settings.yearly'] },
  { section: 'backup', titleKey: 'settings.backup_retention', detailKey: 'settings.backup_retention_description', termKeys: ['settings.keep_all_backups', 'settings.keep_latest_backups'] },
  { section: 'backup', titleKey: 'settings.backup_target', termKeys: ['settings.add_backup_target', 'settings.webdav_backup', 'settings.s3_backup', 'settings.test_connection', 'settings.enabled'] },
  { section: 'backup', titleKey: 'settings.email_backup_enabled', detailKey: 'settings.email_backup_enabled_hint' },
  { section: 'backup', titleKey: 'settings.email_backup_attachments', detailKey: 'settings.email_backup_attachments_hint' },
  { section: 'backup', titleKey: 'settings.email_backup_path', detailKey: 'settings.email_backup_path_hint' },
  { section: 'backup', titleKey: 'settings.email_backup_last_run' },
  { section: 'backup', titleKey: 'settings.back_up_now' },
  { section: 'backup', titleKey: 'settings.latest_backups' },

  { section: 'sync', titleKey: 'settings.realtime_sync', detailKey: 'settings.receive_changes_from_other_devices_quickly' },
  { section: 'sync', titleKey: 'settings.polling_interval' },

  { section: 'mcp', titleKey: 'settings.mcp_enable', detailKey: 'settings.mcp_enable_desc' },
  { section: 'mcp', titleKey: 'settings.mcp_write_access', detailKey: 'settings.mcp_write_access_desc' },
  { section: 'mcp', titleKey: 'settings.mcp_trash_access', detailKey: 'settings.mcp_trash_access_desc' },
  { section: 'mcp', titleKey: 'settings.mcp_todo_read_access', detailKey: 'settings.mcp_todo_read_access_desc' },
  { section: 'mcp', titleKey: 'settings.mcp_email_access', detailKey: 'settings.mcp_email_access_desc' },
  { section: 'mcp', titleKey: 'settings.mcp_ai_search', detailKey: 'settings.mcp_ai_search_desc', termKeys: ['settings.mcp_ai_search_reindex', 'settings.mcp_ai_search_clear'] },
  { section: 'mcp', titleKey: 'settings.mcp_api_keys', detailKey: 'settings.mcp_api_keys_desc', termKeys: ['settings.mcp_api_key_create', 'settings.mcp_api_key_revoke'] },
  { section: 'mcp', titleKey: 'settings.mcp_endpoint', detailKey: 'settings.mcp_endpoint_desc' },
  { section: 'mcp', titleKey: 'settings.mcp_transport' },
  { section: 'mcp', titleKey: 'settings.mcp_permissions' },
  { section: 'mcp', titleKey: 'settings.mcp_privacy', detailKey: 'settings.mcp_privacy_desc' },
  { section: 'mcp', titleKey: 'settings.mcp_connect_clients', detailKey: 'settings.mcp_connect_desc' },

  { section: 'account', titleKey: 'settings.personal_profile', termKeys: ['settings.display_name', 'settings.change_avatar', 'settings.username_is_sign_in_id'] },
  { section: 'account', titleKey: 'settings.login_password', detailKey: 'settings.username_value0_changing_the_password_signs_out_other_devices', termKeys: ['settings.change_password', 'settings.current_password', 'settings.new_password'] },
  { section: 'account', titleKey: 'settings.sign_in_security', termKeys: ['settings.totp_enable', 'settings.totp_disable'] },
  { section: 'account', titleKey: 'settings.totp_title', termKeys: ['settings.totp_authenticator_code', 'settings.current_password'] },
  { section: 'account', titleKey: 'common.open_registration', termKeys: ['settings.registration_open', 'settings.registration_closed'] },
  { section: 'account', titleKey: 'common.exit', termKeys: ['common.log_out', 'sidebar.log_out'] },

  { section: 'data', titleKey: 'settings.overview', termKeys: ['settings.total_words', 'settings.version_history'] },
  { section: 'data', titleKey: 'settings.export_to_zip', detailKey: 'settings.includes_every_note_folder_tag_and_attachment_for_a_complete_restore_plu' },
  { section: 'data', titleKey: 'settings.export_to_json', detailKey: 'settings.structured_note_data_without_attachment_binaries_download_zip_for_a_comp' },
  { section: 'data', titleKey: 'settings.restore_backup_folder', detailKey: 'settings.restore_backup_folder_description' },
  { section: 'data', titleKey: 'settings.music_backup_restore_settings', detailKey: 'settings.restore_backup_folder_description' },
  { section: 'data', titleKey: 'settings.import_file', detailKey: 'settings.supports_md_txt_zip_and_inkstone_json_exports_for_matching_ids_the_newer' },
  { section: 'data', titleKey: 'settings.url_clip', detailKey: 'settings.url_clip_description' },
  { section: 'data', titleKey: 'settings.download_sharded_backup', detailKey: 'settings.sharded_backup_description' },
  { section: 'data', titleKey: 'settings.rebuild_search_index', detailKey: 'settings.try_this_when_your_search_results_don_t_look_right' },
  { section: 'data', titleKey: 'settings.rebuild_summaries', detailKey: 'settings.rebuild_summaries_desc' },
  { section: 'data', titleKey: 'settings.clean_unreferenced_attachments', detailKey: 'settings.delete_pictures_and_files_that_no_longer_appear_in_any_notes' },
  { section: 'data', titleKey: 'settings.empty_trash', detailKey: 'settings.permanently_delete_every_note_in_trash' },
  { section: 'data', titleKey: 'settings.maintenance', termKeys: ['settings.attachment_storage', 'settings.clean_up'] },

  { section: 'shares', titleKey: 'share.shared_notes', termKeys: ['share.active'] },

  { section: 'about', titleKey: 'settings.version', termKeys: ['settings.recheck_updates'] },
  { section: 'about', titleKey: 'settings.current_version' },
  { section: 'about', titleKey: 'settings.latest_version' },
  { section: 'about', titleKey: 'settings.registration_status', detailKey: 'settings.new_accounts_can_currently_register_with_a_username_and_password' },
  { section: 'about', titleKey: 'settings.deployment_updates', termKeys: ['settings.recheck_updates', 'settings.up_to_date'] },
  { section: 'about', titleKey: 'pwa.app_installation', termKeys: ['pwa.installed'] },
  { section: 'about', titleKey: 'pwa.install_inkstone', detailKey: 'pwa.install_description', termKeys: ['pwa.install'] },
  { section: 'about', titleKey: 'pwa.complete_offline_access' },
  { section: 'about', titleKey: 'common.github', termKeys: ['settings.open_github_repository', 'settings.open_official_repository'] },
  { section: 'automation', titleKey: 'settings.quickadd_enabled' },
  { section: 'automation', titleKey: 'settings.quickadd_notifications' },
  { section: 'automation', titleKey: 'settings.quickadd_cancel_notice' },
  { section: 'automation', titleKey: 'settings.quickadd_nested_search' },
  { section: 'automation', titleKey: 'settings.quickadd_selection_as_value' },
  { section: 'automation', titleKey: 'settings.quickadd_drafts' },
  { section: 'automation', titleKey: 'quickadd.field_one_page', termKeys: ['quickadd.one_page_auto', 'quickadd.one_page_always', 'quickadd.one_page_never'] },
  { section: 'automation', titleKey: 'quickadd.field_startup_scope', detailKey: 'quickadd.field_startup_scope_desc', termKeys: ['quickadd.startup_scope_day', 'quickadd.startup_scope_session'] },
  { section: 'automation', titleKey: 'settings.quickadd_default_folder' },
  { section: 'automation', titleKey: 'settings.quickadd_date_format' },
  { section: 'automation', titleKey: 'settings.quickadd_time_format' },
  { section: 'automation', titleKey: 'settings.quickadd_global_vars', termKeys: ['quickadd.var_name', 'quickadd.var_value', 'settings.quickadd_add_var', 'settings.quickadd_no_vars'] },
  { section: 'automation', titleKey: 'settings.quickadd_periodic', termKeys: ['quickadd.period_format', 'quickadd.period_template', 'quickadd.no_template'] },
  { section: 'linter', titleKey: 'settings.markdown_linter', termKeys: ['linter.enabled_desc'] },
  { section: 'linter', titleKey: 'settings.linter_lint_on_save' },
  { section: 'linter', titleKey: 'settings.linter_lint_on_paste' },
  { section: 'linter', titleKey: 'settings.linter_lint_on_idle' },
  { section: 'linter', titleKey: 'linter.tabs.general.override_locale.name', termKeys: ['linter.tabs.general.same_as_system_locale', 'settings.english', 'settings.simplified_chinese'] },
  { section: 'linter', titleKey: 'settings.linter_report_changes' },
  { section: 'linter', titleKey: 'settings.linter_record_log' },
  { section: 'linter', titleKey: 'linter.custom_regexes.name', termKeys: ['linter.custom_regexes.add'] },
  { section: 'linter', titleKey: 'linter.folders_to_ignore.name' },
  { section: 'linter', titleKey: 'linter.alias_array_style.name' },
  { section: 'linter', titleKey: 'linter.tag_array_style.name' },
  { section: 'linter', titleKey: 'linter.default_array_style.name' },
  { section: 'linter', titleKey: 'linter.escape_character.name' },
  { section: 'linter', titleKey: 'linter.math_dollar_signs.name' },
  { section: 'linter', titleKey: 'linter.reset_defaults.name' },
  { section: 'automation', titleKey: 'settings.quickadd_choices', termKeys: ['quickadd.new_template_choice', 'quickadd.new_capture_choice', 'quickadd.new_macro_choice', 'quickadd.new_group_choice', 'quickadd.no_choices', 'quickadd.run_now', 'quickadd.duplicate'] },
  { section: 'automation', titleKey: 'settings.quickadd_transport', termKeys: ['quickadd.import', 'quickadd.export', 'quickadd.import_merge', 'quickadd.import_replace'] },

  { section: 'templater', titleKey: 'settings.templater_highlight' },
  { section: 'templater', titleKey: 'settings.templater_highlight_mobile' },
  { section: 'templater', titleKey: 'settings.templater_intellisense', detailKey: 'settings.templater_intellisense_desc', termKeys: ['templater.intellisense_off', 'templater.intellisense_params_returns', 'templater.intellisense_params', 'templater.intellisense_returns', 'templater.intellisense_description'] },
  { section: 'templater', titleKey: 'settings.templater_reference', detailKey: 'settings.templater_reference_desc', termKeys: ['templater.ref.open', 'templater.ref.filter', 'templater.ref.profile_local', 'templater.ref.profile_community', 'templater.ref.profile_startup'] },
  { section: 'templater', titleKey: 'settings.templater_auto_cursor' },
  { section: 'templater', titleKey: 'settings.templater_jump_after_create' },
  { section: 'templater', titleKey: 'settings.templater_hotkeys', detailKey: 'settings.templater_hotkeys_desc', termKeys: ['templater.hotkey.chord', 'templater.hotkey.insert', 'templater.hotkey.create', 'templater.hotkey.filter'] },
  { section: 'templater', titleKey: 'settings.templater_creation_mode', detailKey: 'settings.templater_creation_mode_desc', termKeys: ['templater.mode_none', 'templater.mode_folder', 'templater.mode_regex'] },
  { section: 'templater', titleKey: 'settings.templater_device_trigger', detailKey: 'settings.templater_device_trigger_desc' },
  { section: 'templater', titleKey: 'settings.templater_folder_triggers', detailKey: 'settings.templater_folder_triggers_desc', termKeys: ['templater.trigger.folder', 'templater.trigger.template', 'templater.trigger.add', 'templater.trigger.root'] },
  { section: 'templater', titleKey: 'settings.templater_regex_triggers', detailKey: 'settings.templater_regex_triggers_desc', termKeys: ['templater.trigger.regex', 'templater.trigger.regex_placeholder'] },
  { section: 'templater', titleKey: 'settings.templater_ignored_folders', detailKey: 'settings.templater_ignored_folders_desc', termKeys: ['templater.ignored.add'] },
  { section: 'templater', titleKey: 'settings.templater_device_startup', detailKey: 'settings.templater_device_startup_desc' },
  { section: 'templater', titleKey: 'settings.templater_startup', detailKey: 'settings.templater_startup_desc', termKeys: ['templater.startup.add', 'templater.startup.choose'] },
  { section: 'templater', titleKey: 'settings.templater_script_folder', detailKey: 'settings.templater_script_folder_desc', termKeys: ['templater.script.none'] },
  { section: 'templater', titleKey: 'settings.templater_script_policy', detailKey: 'settings.templater_script_policy_desc', termKeys: ['templater.policy_readonly', 'templater.policy_trusted'] },
  { section: 'templater', titleKey: 'settings.templater_web', detailKey: 'settings.templater_web_desc' },
  { section: 'about', titleKey: 'common.exit', termKeys: ['common.log_out', 'sidebar.log_out'] },

  { section: 'excalidraw', titleKey: 'settings.excalidraw_folder', detailKey: 'settings.excalidraw_folder_desc' },
  { section: 'mindmap', titleKey: 'settings.mindmap_folder', detailKey: 'settings.mindmap_folder_desc' },
  { section: 'mindmap', titleKey: 'settings.mindmap_template', detailKey: 'settings.mindmap_template_desc' },
  { section: 'mindmap', titleKey: 'settings.mindmap_prefix', detailKey: 'settings.mindmap_prefix_desc' },
  { section: 'mindmap', titleKey: 'settings.mindmap_date_format', detailKey: 'settings.mindmap_date_format_desc' },
  { section: 'mindmap', titleKey: 'settings.mindmap_extension', detailKey: 'settings.mindmap_extension_desc' },
  { section: 'mindmap', titleKey: 'settings.mindmap_autosave', detailKey: 'settings.mindmap_autosave_desc' },
  { section: 'mindmap', titleKey: 'settings.mindmap_undo_limit', detailKey: 'settings.mindmap_undo_limit_desc' },
  { section: 'mindmap', titleKey: 'settings.mindmap_direction', detailKey: 'settings.mindmap_direction_desc' },
  { section: 'rss', titleKey: 'notes.webhooks_title', detailKey: 'notes.webhooks_desc', termKeys: ['notes.webhook_event_rss_article', 'notes.webhook_create'] },
  { section: 'reading', titleKey: 'settings.reading_notes_folder', detailKey: 'settings.reading_notes_folder_desc' },
  { section: 'reading', titleKey: 'settings.reading_auto_note', detailKey: 'settings.reading_auto_note_desc' },
  { section: 'reading', titleKey: 'settings.reading_backlinks', detailKey: 'settings.reading_backlinks_desc' },
  { section: 'reading', titleKey: 'settings.reading_export_colors', detailKey: 'settings.reading_export_colors_desc' },
  { section: 'reading', titleKey: 'settings.reading_default_color', detailKey: 'settings.reading_default_color_desc' },
  { section: 'reading', titleKey: 'settings.reading_timer', detailKey: 'settings.reading_timer_desc' },
  { section: 'reading', titleKey: 'settings.reading_daily_goal', detailKey: 'settings.reading_daily_goal_desc' },
  { section: 'reading', titleKey: 'settings.reading_translate', detailKey: 'settings.reading_translate_desc', termKeys: ['reading.engine_free', 'reading.engine_ai'] },
  { section: 'reading', titleKey: 'settings.reading_translate_engine', detailKey: 'settings.reading_translate_engine_desc' },
  { section: 'reading', titleKey: 'settings.reading_shelf', detailKey: 'settings.reading_shelf_desc', termKeys: ['reading.export_library', 'reading.import_library', 'settings.reading_reset'] },
  { section: 'ink', titleKey: 'settings.ink_folder', detailKey: 'settings.ink_folder_desc' },
  { section: 'ink', titleKey: 'settings.ink_prefix', detailKey: 'settings.ink_prefix_desc' },
  { section: 'ink', titleKey: 'settings.ink_date_format', detailKey: 'settings.ink_date_format_desc' },
  { section: 'ink', titleKey: 'settings.ink_extension', detailKey: 'settings.ink_extension_desc' },
  { section: 'ink', titleKey: 'settings.ink_autosave', detailKey: 'settings.ink_autosave_desc' },
  { section: 'ink', titleKey: 'settings.ink_paper', termKeys: ['settings.ink_paper_grid', 'settings.ink_paper_dots', 'settings.ink_paper_lines', 'settings.ink_paper_cornell', 'settings.ink_paper_music', 'settings.ink_paper_weekly', 'settings.ink_paper_blank'] },
  { section: 'ink', titleKey: 'settings.ink_color', termKeys: ['settings.ink_color_auto', 'settings.ink_color_custom'] },
  { section: 'ink', titleKey: 'settings.ink_canvas', detailKey: 'settings.ink_canvas_desc', termKeys: ['settings.ink_canvas_theme', 'settings.ink_canvas_dark'] },
  { section: 'ink', titleKey: 'settings.ink_pressure', detailKey: 'settings.ink_pressure_desc', termKeys: ['settings.ink_pressure_fixed', 'settings.ink_pressure_subtle', 'settings.ink_pressure_natural'] },
  { section: 'ink', titleKey: 'settings.ink_adjacent', detailKey: 'settings.ink_adjacent_desc', termKeys: ['settings.ink_reset'] },
  { section: 'mindmap', titleKey: 'settings.mindmap_compact', detailKey: 'settings.mindmap_compact_desc' },
  { section: 'mindmap', titleKey: 'settings.mindmap_adjacent', detailKey: 'settings.mindmap_adjacent_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_template_path', detailKey: 'settings.excalidraw_template_path_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_script_folder', detailKey: 'settings.excalidraw_script_folder_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_show_release_notes', detailKey: 'settings.excalidraw_show_release_notes_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_compress', detailKey: 'settings.excalidraw_compress_desc' },

  { section: 'excalidraw', titleKey: 'settings.excalidraw_autosave_interval', detailKey: 'settings.excalidraw_autosave_interval_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_filename_prefix', detailKey: 'settings.excalidraw_filename_prefix_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_filename_date_format', detailKey: 'settings.excalidraw_filename_date_format_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_use_extension', detailKey: 'settings.excalidraw_use_extension_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_embed_prefix_filename', detailKey: 'settings.excalidraw_embed_prefix_filename_desc' },

  { section: 'excalidraw', titleKey: 'settings.excalidraw_ai_enabled', detailKey: 'settings.excalidraw_ai_enabled_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_ai_provider', detailKey: 'settings.excalidraw_ai_provider_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_ai_model', detailKey: 'settings.excalidraw_ai_model_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_ai_image_model', detailKey: 'settings.excalidraw_ai_image_model_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_ai_verbose_logging', detailKey: 'settings.excalidraw_ai_verbose_logging_desc' },

  { section: 'excalidraw', titleKey: 'settings.excalidraw_match_theme', detailKey: 'settings.excalidraw_match_theme_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_dynamic_styling', detailKey: 'settings.excalidraw_dynamic_styling_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_lefthanded', detailKey: 'settings.excalidraw_lefthanded_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_default_mode', detailKey: 'settings.excalidraw_default_mode_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_grid_mode', detailKey: 'settings.excalidraw_grid_mode_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_grid_size', detailKey: 'settings.excalidraw_grid_size_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_grid_snap', detailKey: 'settings.excalidraw_grid_snap_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_disable_double_click_edit', detailKey: 'settings.excalidraw_disable_double_click_edit_desc' },

  { section: 'excalidraw', titleKey: 'settings.excalidraw_link_brackets', detailKey: 'settings.excalidraw_link_brackets_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_link_prefix', detailKey: 'settings.excalidraw_link_prefix_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_url_prefix', detailKey: 'settings.excalidraw_url_prefix_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_link_opacity', detailKey: 'settings.excalidraw_link_opacity_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_allow_ctrl_click', detailKey: 'settings.excalidraw_allow_ctrl_click_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_open_in_adjacent', detailKey: 'settings.excalidraw_open_in_adjacent_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_parse_todo', detailKey: 'settings.excalidraw_parse_todo_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_todo_prefix', detailKey: 'settings.excalidraw_todo_prefix_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_done_prefix', detailKey: 'settings.excalidraw_done_prefix_desc' },

  { section: 'excalidraw', titleKey: 'settings.excalidraw_default_embed_mode', detailKey: 'settings.excalidraw_default_embed_mode_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_embed_card_height', detailKey: 'settings.excalidraw_embed_card_height_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_embed_match_theme', detailKey: 'settings.excalidraw_embed_match_theme_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_export_with_bg', detailKey: 'settings.excalidraw_export_with_bg_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_png_scale', detailKey: 'settings.excalidraw_png_scale_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_export_padding', detailKey: 'settings.excalidraw_export_padding_desc' },

  { section: 'excalidraw', titleKey: 'settings.excalidraw_md_card_width', detailKey: 'settings.excalidraw_md_card_width_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_md_card_height', detailKey: 'settings.excalidraw_md_card_height_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_md_one_click_edit', detailKey: 'settings.excalidraw_md_one_click_edit_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_pdf_import_scale', detailKey: 'settings.excalidraw_pdf_import_scale_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_pdf_border_box', detailKey: 'settings.excalidraw_pdf_border_box_desc' },

  { section: 'excalidraw', titleKey: 'settings.excalidraw_num_custom_pens', detailKey: 'settings.excalidraw_num_custom_pens_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_default_stroke_width', detailKey: 'settings.excalidraw_default_stroke_width_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_default_fill_style', detailKey: 'settings.excalidraw_default_fill_style_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_default_roughness', detailKey: 'settings.excalidraw_default_roughness_desc' },

  { section: 'excalidraw', titleKey: 'settings.excalidraw_default_font_family', detailKey: 'settings.excalidraw_default_font_family_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_default_font_size', detailKey: 'settings.excalidraw_default_font_size_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_load_chinese_fonts', detailKey: 'settings.excalidraw_load_chinese_fonts_desc' },

  { section: 'excalidraw', titleKey: 'settings.excalidraw_latex_boilerplate', detailKey: 'settings.excalidraw_latex_boilerplate_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_latex_font_size', detailKey: 'settings.excalidraw_latex_font_size_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_property_suggestions', detailKey: 'settings.excalidraw_property_suggestions_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_file_tag', detailKey: 'settings.excalidraw_file_tag_desc' },

  { section: 'excalidraw', titleKey: 'settings.excalidraw_enable_onload_scripts', detailKey: 'settings.excalidraw_enable_onload_scripts_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_enable_save_hooks', detailKey: 'settings.excalidraw_enable_save_hooks_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_startup_script_path', detailKey: 'settings.excalidraw_startup_script_path_desc' },

  { section: 'excalidraw', titleKey: 'settings.excalidraw_compatibility_mode', detailKey: 'settings.excalidraw_compatibility_mode_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_embed_md_comments', detailKey: 'settings.excalidraw_embed_md_comments_desc' },
  { section: 'excalidraw', titleKey: 'settings.excalidraw_sync_excalidraw', detailKey: 'settings.excalidraw_sync_excalidraw_desc' },
  { section: 'todo', titleKey: 'assistant.settings.timezone', detailKey: 'assistant.settings.timezone_hint' },
  { section: 'todo', titleKey: 'settings.todo_digest', detailKey: 'settings.todo_digest_hint', termKeys: ['settings.todo_digest_time'] },
  { section: 'todo', titleKey: 'settings.todo_default_remind', detailKey: 'settings.todo_default_remind_hint', termKeys: ['settings.todo_default_remind_none'] },
  { section: 'todo', titleKey: 'settings.todo_single_key_shortcuts', detailKey: 'settings.todo_single_key_shortcuts_hint' },
  { section: 'todo', titleKey: 'settings.todo_goals', detailKey: 'settings.todo_goals_hint' },
  { section: 'todo', titleKey: 'settings.todo_focus', detailKey: 'settings.todo_focus_hint' },
  { section: 'todo', titleKey: 'settings.todo_focus_strategy', detailKey: 'settings.todo_focus_strategy_hint', termKeys: ['settings.todo_focus_strategy_countdown', 'settings.todo_focus_strategy_pomodoro', 'settings.todo_focus_strategy_flowtime'] },
  { section: 'todo', titleKey: 'settings.todo_focus_minutes', detailKey: 'settings.todo_focus_minutes_hint' },
  { section: 'todo', titleKey: 'settings.todo_focus_pomodoro', detailKey: 'settings.todo_focus_pomodoro_hint', termKeys: ['settings.todo_focus_pomodoro_work', 'settings.todo_focus_pomodoro_short', 'settings.todo_focus_pomodoro_long', 'settings.todo_focus_pomodoro_every'] },
  { section: 'todo', titleKey: 'settings.todo_focus_flowtime', detailKey: 'settings.todo_focus_flowtime_hint', termKeys: ['settings.todo_focus_flowtime_break', 'settings.todo_focus_flowtime_percent'] },
  { section: 'todo', titleKey: 'settings.todo_focus_pause_break', detailKey: 'settings.todo_focus_pause_break_hint' },
  { section: 'todo', titleKey: 'settings.todo_workday_estimate', detailKey: 'settings.todo_workday_estimate_hint' },
  { section: 'todo', titleKey: 'settings.todo_finish_day', detailKey: 'settings.todo_finish_day_hint' },
  { section: 'todo', titleKey: 'settings.todo_saved_filters', detailKey: 'settings.todo_saved_filters_hint', termKeys: ['settings.todo_saved_filters_syntax'] },
  { section: 'todo', titleKey: 'settings.todo_templates', detailKey: 'settings.todo_templates_hint' },
  { section: 'todo', titleKey: 'settings.todo_import', detailKey: 'settings.todo_import_hint', termKeys: ['settings.todo_import_conflict'] },
  { section: 'todo', titleKey: 'settings.todo_import_json', detailKey: 'settings.todo_import_json_hint', termKeys: ['settings.todo_import_conflict'] },
  { section: 'todo', titleKey: 'settings.todo_share_target', detailKey: 'settings.todo_share_target_hint' },
  { section: 'todo', titleKey: 'settings.todo_feed', detailKey: 'settings.todo_feed_hint' },
]

const MAX_HITS = 80
const TIER_SECTION = 1
const TIER_TERM = 2
const TIER_TITLE = 3

type PreparedEntry = {
  entry: SettingsSearchEntry
  title: string
  detail: string
  titles: string[]
  extras: string[]
  sectionText: string[]
}

let prepared: PreparedEntry[] | null = null
let preparedKey = ''

function lowerVariants(key: MessageKey): string[] {
  return localizedTexts(key).map((value) => value.toLowerCase())
}

function bestTier(term: string, titles: string[], extras: string[], sectionText: string[]): number {
  // The tier is a literal ranking: a crawling subsequence match would float an unrelated row to the
  // top of a settings list. Only the reading of the Chinese is added here, so the initials of a
  // Chinese label reach it while `sa` still cannot reach a latin label that merely starts with them.
  const found = (values: string[]) => values.some((value) => value.includes(term) || matchesReading(value, term))
  if (found(titles))
    return TIER_TITLE
  if (found(extras))
    return TIER_TERM
  return found(sectionText) ? TIER_SECTION : 0
}

function prepareIndex(): PreparedEntry[] {
  const key = `${getLocale()}:${getLocaleResources()}`
  if (prepared && preparedKey === key)
    return prepared
  preparedKey = key
  const sectionTexts = new Map<SettingsSection, string[]>()
  prepared = SETTINGS_SEARCH_INDEX.map((entry) => {
    let sectionText = sectionTexts.get(entry.section)
    if (!sectionText) {
      sectionText = lowerVariants(SECTION_LABEL_KEYS[entry.section])
      sectionTexts.set(entry.section, sectionText)
    }
    return {
      entry,
      title: t(entry.titleKey),
      detail: entry.detailKey ? t(entry.detailKey) : '',
      titles: lowerVariants(entry.titleKey),
      extras: [
        ...(entry.detailKey ? lowerVariants(entry.detailKey) : []),
        ...(entry.termKeys ?? []).flatMap(lowerVariants),
      ],
      sectionText,
    }
  })
  return prepared
}

// every rule the linter can switch on is a row of its own, so a reader who knows a rule's name
// finds the page without opening the section first
for (const rule of LINTER_RULE_SEARCH_ENTRIES) {
  SETTINGS_SEARCH_INDEX.push({
    section: 'linter',
    titleKey: rule.nameKey,
    detailKey: rule.descriptionKey,
    termKeys: rule.optionNameKeys,
  })
}

export function searchSettings(query: string): SettingsSearchHit[] {
  const terms = query.trim().toLowerCase().replace(/\s+/g, ' ').split(' ').filter(Boolean)
  if (!terms.length)
    return []
  const needle = terms.join(' ')
  const hits: SettingsSearchHit[] = []
  for (const item of prepareIndex()) {
    let tier = TIER_TITLE + 1
    for (const term of terms) {
      const found = bestTier(term, item.titles, item.extras, item.sectionText)
      if (!found) {
        tier = 0
        break
      }
      tier = Math.min(tier, found)
    }
    if (!tier)
      continue
    const match = fuzzyMatch(item.title, needle)
    hits.push({
      entry: item.entry,
      title: item.title,
      detail: item.detail,
      score: tier * 1000 + (match ? match.score : 0),
      ranges: match ? match.ranges : [],
    })
  }
  hits.sort((a, b) => b.score - a.score)
  return hits.slice(0, MAX_HITS)
}

export function countBySection(hits: SettingsSearchHit[]): Map<SettingsSection, number> {
  const counts = new Map<SettingsSection, number>()
  for (const hit of hits)
    counts.set(hit.entry.section, (counts.get(hit.entry.section) ?? 0) + 1)
  return counts
}
