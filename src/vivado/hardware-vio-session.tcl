# Hardware Manager session helpers reused by hardware-vio.tcl and persistent VIO actions.
proc vio_session_init {targetName deviceName part probes expected} {
    global vios
    set actual [version -short]
    if {$actual ne $expected} {error "Vivado version $actual does not match XPR $expected"}
    open_hw
    connect_hw_server -url localhost:3121
    set targets {}
    foreach t [get_hw_targets -quiet] {
        if {$t eq $targetName} {lappend targets $t}
    }
    if {[llength $targets] != 1} {error "Selected cable not found"}
    open_hw_target [lindex $targets 0]
    set devices {}
    foreach d [get_hw_devices -quiet] {
        if {$d eq $deviceName} {lappend devices $d}
    }
    if {[llength $devices] != 1} {error "Selected device not found"}
    set device [lindex $devices 0]
    set actual [get_property PART $device]
    if {![string equal -nocase $part $actual]} {error "Unexpected device part $actual"}
    current_hw_device $device
    set_property PROBES.FILE [file normalize $probes] $device
    refresh_hw_device $device
    if {[get_property REGISTER.IR.BIT5_DONE $device] ne "1"} {error "Device DONE is low"}
    set ::sessionDevice $device
    foreach core [get_hw_ilas -quiet -of_objects $device] {
        set name [get_property CELL_NAME $core]
        set depth [get_property CONTROL.DATA_DEPTH $core]
        record ila $name $depth
        foreach p [get_hw_probes -quiet -of_objects $core] {
            record probe [get_property NAME $p] [get_property WIDTH $p]
        }
    }
    set vios [get_hw_vios -quiet -of_objects $device]
    if {[llength $vios]} {vio_report $vios}
}

proc ila_session_core {name} {
    set matches {}
    foreach core [get_hw_ilas -quiet -of_objects $::sessionDevice] {
        if {[get_property CELL_NAME $core] eq $name} {lappend matches $core}
    }
    if {[llength $matches] != 1} {error "ILA not found or ambiguous: $name"}
    return [lindex $matches 0]
}

proc vio_session_core {name} {
    global vios
    set matches {}
    foreach v $vios {
        if {[get_property CELL_NAME $v] eq $name} {lappend matches $v}
    }
    if {[llength $matches] != 1} {error "VIO not found or ambiguous: $name"}
    return [lindex $matches 0]
}

proc vio_session_run {coreName operation} {
    global vios pulse duration
    set core [vio_session_core $coreName]
    if {$operation eq "read"} {
        vio_report $vios
    } elseif {$operation eq "write"} {
        vio_stage $core
        vio_report $vios
    } elseif {$operation eq "pulse"} {
        refresh_hw_vio -update_output_values $core
        set output [vio_output $core $pulse]
        if {[get_property WIDTH $output] != 1 || [vio_hex [get_property OUTPUT_VALUE $output]] ne "0"} {
            error "Pulse requires a single-bit output currently low: $pulse"
        }
        vio_pulse $core $output
        vio_report $vios
    } else {
        error "Unknown VIO session operation: $operation"
    }
}

proc hardware_session_capture {ilaCell vioCell pulseName} {
    global triggerCount triggerMode position waitMs vios pulse duration
    set core [ila_session_core $ilaCell]
    set vio {}
    set output {}
    if {$pulseName ne ""} {
        set vio [vio_session_core $vioCell]
        refresh_hw_vio -update_output_values $vio
        set output [vio_output $vio $pulseName]
        if {[get_property WIDTH $output] != 1 || [vio_hex [get_property OUTPUT_VALUE $output]] ne "0"} {
            error "Pulse requires a single-bit output currently low: $pulseName"
        }
    }
    capture $core $vio $output
    if {[llength $vios]} {vio_report $vios}
}

proc vio_session_shutdown {} {
    catch {close_hw_target}
    catch {disconnect_hw_server}
    catch {close_hw}
}
