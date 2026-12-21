# Shared ILA capture procedure used by batch and persistent Hardware Manager sessions.
proc capture {core vio output} {
    global triggerCount triggerMode position waitMs
    set depth [get_property CONTROL.DATA_DEPTH $core]
    if {$position >= $depth} {error "Trigger position outside ILA depth $depth"}
    set conditions {}
    for {set i 0} {$i < $triggerCount} {incr i} {
        set name [set ::triggerProbe$i]
        set compare [set ::triggerCompare$i]
        set matched {}
        foreach probe [get_hw_probes -of_objects $core] {
            if {[get_property NAME $probe] eq $name} {lappend matched $probe}
        }
        if {[llength $matched] != 1} {error "Trigger probe not found or ambiguous: $name"}
        if {[get_property WIDTH $matched] != [string length $compare]} {
            error "Trigger width does not match probe: $name"
        }
        lappend conditions [list $matched $compare]
    }
    if {$triggerCount > 0 && [lsearch -exact {AND OR NAND NOR} $triggerMode] < 0} {
        error "Unsupported trigger mode: $triggerMode"
    }
    reset_hw_ila -reset_compare_values true $core
    set_property CONTROL.TRIGGER_POSITION $position $core
    if {$triggerCount == 0} {
        run_hw_ila -trigger_now $core
    } else {
        set_property CONTROL.TRIGGER_CONDITION $triggerMode $core
        foreach entry $conditions {
            lassign $entry probe compare
            set_property TRIGGER_COMPARE_VALUE "eq[string length $compare]'b$compare" $probe
        }
        run_hw_ila $core
    }
    record armed
    if {$output ne "" && [catch {vio_pulse $vio $output} cause]} {
        catch {stop_hw_ila $core}
        error $cause
    }
    if {[catch {wait_on_hw_ila -timeout [expr {$waitMs / 60000.0}] $core} why]} {
        catch {stop_hw_ila $core}
        error "ILA wait failed: $why"
    }
    set data [upload_hw_ila_data $core]
    write_hw_ila_data -csv_file capture.csv $data
    write_hw_ila_data -vcd_file capture.vcd $data
    record captured $depth
}
