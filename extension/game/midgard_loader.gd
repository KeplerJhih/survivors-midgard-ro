extends Node

# Stable loader. Keep this file small: it is only injected when the game starts.
# The cheat logic lives in midgard_module.gd and can be hot-swapped at runtime.

var features := {
	"enabled": true,
	"map_attack": false,
	"map_vacuum": false,
	"auto_pickup": false,
	"invincible": false,
	"no_cooldown": false,
	"auto_continue": false,
	"auto_loop": false,
	"auto_interact": false,
	"auto_next_portal": false,
	"auto_quest": true,
	"auto_checks": true,
	"autopilot": false,
	"damage_boost": false,
	"damage_mult": 10.0,
	"job_choice": "none",
	"chest_choice": "none",
}

var module: Node
var js_cmd
var js_reload
var reload_n := 0
var last_publish := 0

func _ready() -> void:
	process_mode = Node.PROCESS_MODE_ALWAYS
	process_priority = 1000
	_load_settings()
	_load_module("res://midgard_module.gd")
	if OS.has_feature("web"):
		js_cmd = JavaScriptBridge.create_callback(_on_cmd)
		js_reload = JavaScriptBridge.create_callback(_on_reload)
		var win = JavaScriptBridge.get_interface("window")
		win.__midgardCheatCmd = js_cmd
		win.__midgardCheatReload = js_reload
		win.__midgardCheatReady = true
	_publish()
	print("[MC] loader ready")

func _load_settings() -> void:
	if not FileAccess.file_exists("res://mc_settings.json"):
		return
	var f := FileAccess.open("res://mc_settings.json", FileAccess.READ)
	if f == null:
		return
	var data = JSON.parse_string(f.get_as_text())
	if data is Dictionary:
		for k in features.keys():
			if data.has(k):
				if k == "damage_mult":
					features[k] = float(data[k])
				else:
					features[k] = bool(data[k])

func _load_module(path: String) -> void:
	if module != null:
		module.queue_free()
		module = null
	var s = load(path)
	if s == null:
		print("[MC] module load failed: ", path)
		return
	module = Node.new()
	module.name = "MidgardCheatModule"
	module.set_script(s)
	module.set("loader", self)
	module.set("features_ref", features)
	add_child(module)

func _on_cmd(args: Array) -> void:
	var cmd := str(args[0]) if args.size() > 0 else ""
	if cmd.begins_with("set:"):
		var parts := cmd.split(":")
		if parts.size() >= 3:
			var key := parts[1]
			if key != "damage_mult":
				# Allow features added by a hot-reloaded module without
				# restarting the game to add them to this loader's defaults.
				features[key] = (parts[2] == "1" or parts[2] == "true")
				_publish()
				return
	if cmd.begins_with("setnum:"):
		var parts := cmd.split(":")
		if parts.size() >= 3:
			var key := parts[1]
			if key == "damage_mult":
				features[key] = clampf(float(parts[2]), 1.0, 100.0)
				_publish()
				return
	if cmd.begins_with("setstr:"):
		var parts := cmd.split(":")
		if parts.size() >= 3:
			features[parts[1]] = parts[2]
			_publish()
			return
	if cmd == "state":
		_publish()
		return
	if module != null and module.has_method("cmd"):
		module.call("cmd", args)

func _on_reload(args: Array) -> void:
	var src := str(args[0]) if args.size() > 0 else ""
	if src.is_empty():
		return
	reload_n += 1
	var path := "user://mc_module_%d.gd" % reload_n
	var f := FileAccess.open(path, FileAccess.WRITE)
	if f == null:
		print("[MC] reload write failed")
		return
	f.store_string(src)
	f.close()
	_load_module(path)
	if module != null:
		print("[MC] module reloaded n=", reload_n)
	_publish()

func _publish() -> void:
	if not OS.has_feature("web"):
		return
	var d := {"features": features}
	if module != null and module.has_method("status"):
		d["status"] = module.call("status")
	var s := JSON.stringify(d)
	JavaScriptBridge.eval("window.postMessage({type:'MC_STATE', state: %s}, '*');" % s)

func _process(_dt: float) -> void:
	if Time.get_ticks_msec() - last_publish > 1000:
		last_publish = Time.get_ticks_msec()
		_publish()
