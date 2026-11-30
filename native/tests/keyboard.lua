-- players, keys and text (r64n test with --press A --press2 UP --keys q,space,f1 --type "Hello ñ")
local n = 0
function update()
  n = n + 1
  if n == 1 then
    print(btn(BTN_A), btn(BTN_A, 1), btn(BTN_A, 2), btn(UP, 2), btn(UP, 3), btn(UP, 4), pads())
    print(key("q"), key("Q"), key("space"), key("f1"), key("w"), keyp("q"), btnp(BTN_A))
    print("[" .. textin() .. "]")
  elseif n == 2 then
    print(keyp("q"), key("q"), "[" .. textin() .. "]")
    print((pcall(key, "nothing")), (pcall(btn, UP, 5)), (pcall(btn, UP, 4)))
    -- backward compatibility: the old Spanish key names still work
    print(key("espacio"), key("arriba"))
  end
end
