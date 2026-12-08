extends Node

# Hot-swappable cheat module. The loader keeps the feature state and replaces
# this node when the extension sends new source code.

var loader: Node
var features_ref: Dictionary
var next_level_at := 0.0
var next_continue_at := 0.0
var local_features := {
	"map_attack": false,
	"map_vacuum": false,
	"auto_pickup": false,
	"invincible": false,
	"no_cooldown": false,
	"auto_continue": false,
	"autopilot": false,
	"damage_boost": false,
	"damage_mult": 10.0,
}

func _ready() -> void:
	process_mode = Node.PROCESS_MODE_ALWAYS
	process_priority = 1000
	print("[MC] module ready")

func _features() -> Dictionary:
	return features_ref if features_ref != null else local_features

func _main() -> Node:
	return get_tree().root.get_node_or_null("Main")

func _player(m: Node) -> Node:
	if m == null:
		return null
	var hs = m.get("heroes")
	if hs is Array and hs.size() > 0:
		return hs[0]
	return null

func _send_key(code: int) -> void:
	var ev := InputEventKey.new()
	ev.keycode = code
	ev.physical_keycode = code
	ev.pressed = true
	Input.parse_input_event(ev)
	var ev2 := InputEventKey.new()
	ev2.keycode = code
	ev2.physical_keycode = code
	ev2.pressed = false
	Input.parse_input_event(ev2)

func _process(_dt: float) -> void:
	var m := _main()
	if m == null:
		return
	var p := _player(m)
	if p == null:
		return
	var f := _features()
	if f.get("autopilot", false):
		m.set("autopilot", true)
	if f.get("invincible", false):
		p.set("dodge", 1.0)
		p.set("perfect_dodge", 1.0)
		p.set("shield", 99999.0)
		p.set("aegis_charges", 99)
		p.set("revives", 99)
	if f.get("no_cooldown", false):
		p.set("cd_mult", 0.0)
		var sk = p.get("skills")
		if sk is Dictionary:
			for k in sk.keys():
				var v = sk[k]
				if v is Dictionary:
					v["cd"] = 0.0
	if f.get("damage_boost", false):
		var mult := float(f.get("damage_mult", 10.0))
		p.set("dmg_mult", mult)
		p.set("dmg_sum", mult)
	if f.get("auto_pickup", false) or f.get("map_vacuum", false):
		p.set("magnet", 9999.0)
		p.set("pickup_area", 999.0)
		var ps = m.get("pickups")
		if ps is Array:
			for pick in ps:
				if pick is Dictionary:
					pick["pull"] = true
					if f.get("map_vacuum", false):
						var node = pick.get("node")
						if node is Node3D:
							node.global_position = p.global_position
	if f.get("map_attack", false):
		p.set("area_mult", 9999.0)
		p.set("area_over", 9999.0)
	if f.get("auto_continue", false):
		_auto_continue(m, p)

func _auto_continue(m: Node, p: Node) -> void:
	var pending := int(p.get("pending_levels"))
	var offer = p.get("offer")
	var now := Time.get_ticks_msec()
	if pending > 0 and offer is Array and offer.size() > 0 and now > next_level_at:
		next_level_at = now + 350
		_send_key(KEY_1)
		return
	if float(m.get("time")) > 0.0 and not bool(m.get("running")) and now > next_continue_at:
		if _press_continue_button():
			next_continue_at = now + 700

func _press_continue_button() -> bool:
	for b in get_tree().root.find_children("*", "BaseButton", true, false):
		if b is BaseButton and b.is_visible_in_tree():
			var txt := str(b.get("text")).to_lower()
			if txt.contains("continuar") or txt.contains("continue") or txt.contains("繼續") or txt.contains("seguir") or txt.contains("siguiente"):
				b.emit_signal("pressed")
				print("[MC] pressed continue: ", txt)
				return true
	return false

func cmd(args: Array) -> void:
	var cmd := str(args[0]) if args.size() > 0 else ""
	if cmd.begins_with("set:"):
		var parts := cmd.split(":")
		if parts.size() >= 3:
			var key := parts[1]
			if local_features.has(key) and key != "damage_mult":
				local_features[key] = (parts[2] == "1" or parts[2] == "true")
				print("[MC] local feature ", key, "=", local_features[key])
				return
	if cmd.begins_with("setnum:"):
		var parts := cmd.split(":")
		if parts.size() >= 3 and parts[1] == "damage_mult":
			local_features["damage_mult"] = clampf(float(parts[2]), 1.0, 100.0)
			print("[MC] local damage_mult=", local_features["damage_mult"])
			return
	if cmd == "dump":
		print("[MC] features=", features_ref)
		var m := _main()
		var p := _player(m)
		if p != null:
			print("[MC] player=", p.get_path(), " hp=", p.get("hp"), "/", p.get("max_hp"), " tampered=", p.get("tampered"), " dmg=", p.get("dmg_mult"))
	elif cmd == "enemies":
		var m := _main()
		if m != null:
			var es = m.get("enemies")
			print("[MC] enemies=", es.size() if es is Array else -1)
	elif cmd == "pickups":
		var m := _main()
		if m != null:
			print("[MC] pickups=", m.get("pickups"))
	elif cmd == "buttons":
		for b in get_tree().root.find_children("*", "BaseButton", true, false):
			if b is BaseButton and b.is_visible_in_tree():
				print("[MC] button ", b.get_path(), " text=", b.get("text"))
	elif cmd == "diag":
		_diag()

func _diag() -> void:
	var m := _main()
	var p := _player(m)
	print("[MC] Main=", m, " player=", p)
	if p != null:
		print("[MC] player path=", p.get_path(), " hp=", p.get("hp"), " level=", p.get("level"), " dmg_mult=", p.get("dmg_mult"), " cd_mult=", p.get("cd_mult"), " magnet=", p.get("magnet"), " tampered=", p.get("tampered"))
	if m != null:
		var es = m.get("enemies")
		var ps = m.get("pickups")
		print("[MC] enemies=", es.size() if es is Array else -1, " pickups=", ps.size() if ps is Array else -1, " kills=", m.get("kills"), " time=", m.get("time"))

func status() -> Dictionary:
	var m := _main()
	var p := _player(m)
	if m == null or p == null:
		return {"in_run": false}
	var es = m.get("enemies")
	var ps = m.get("pickups")
	return {
		"in_run": true,
		"hp": p.get("hp"),
		"max_hp": p.get("max_hp"),
		"level": p.get("level"),
		"kills": m.get("kills"),
		"enemies": es.size() if es is Array else -1,
		"pickups": ps.size() if ps is Array else -1,
		"tampered": p.get("tampered"),
		"time": m.get("time"),
	}
