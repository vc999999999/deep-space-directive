extends RefCounted
class_name TraceExport


static func write_jsonl(trace: Array, path: String) -> bool:
    if DirAccess.dir_exists_absolute(path):
        return false
    var temporary: String = path + "." + Crypto.new().generate_random_bytes(6).hex_encode() + ".tmp"
    var file := FileAccess.open(temporary, FileAccess.WRITE)
    if file == null:
        return false
    var size: int = 0
    for event in trace:
        var line: PackedByteArray = (JSON.stringify(event) + "\n").to_utf8_buffer()
        file.store_buffer(line)
        size += line.size()
    file.flush()
    var written: bool = file.get_error() == OK and file.get_length() == size
    file.close()
    if written and DirAccess.rename_absolute(temporary, path) == OK:
        return true
    DirAccess.remove_absolute(temporary)
    return false


static func write_runtime_trace(rt: Runtime, base_dir: String = "user://traces") -> String:
    if DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(base_dir)) != OK:
        return ""
    var path: String = base_dir + "/" + rt.run_id + ".jsonl"
    return path if write_jsonl(rt.trace, path) else ""
