# stages/ — Pipeline stage implementations for the shelf analysis pipeline.
#
# Each module exposes a single `run(...)` function:
#   analyze.run(shelf_name, panorama_path, output_path, *, provider, no_cache)
#   report.run(shelf_name, panorama_path, analysis_path, report_path)
