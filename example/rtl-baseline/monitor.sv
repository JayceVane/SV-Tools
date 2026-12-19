`timescale 1ns/1ps
module monitor;
    reg clk = 0, reset_n = 0, in_valid = 0, out_ready = 0;
    reg [7:0] in_data = 0;
    wire in_ready, out_valid;
    wire [7:0] out_data;
    review_pipe dut (.*);
    integer cycle = 0, sent = 0;
    integer scenario;
    reg gap = 0;
    always #5 clk = !clk;

    // 在 NBA 更新前采样。只记录接口事实，期望值由独立的队列模型生成。
    always @(posedge clk) if (cycle > 0) begin
        $display("EDGE %0d %0t %b %b %b %b %b %b %b", cycle, $time, reset_n,
            in_valid, in_ready, in_data, out_valid, out_ready, out_data);
        gap = reset_n && in_valid && in_ready && (sent == 1 || sent == 4);
        if (!reset_n) sent = 0;
        else if (in_valid && in_ready) sent = sent + 1;
    end

    initial begin
        if (!$value$plusargs("CASE=%d", scenario)) $fatal(1, "CASE required");
        $dumpfile("trace.vcd");
        $dumpvars(1, monitor);
        repeat (2) @(negedge clk);
        for (cycle = 1; cycle <= 28; cycle = cycle + 1) begin
            reset_n = !(scenario == 3 && cycle == 4);
            out_ready = (scenario < 2 || cycle >= 6);
            // 上游等待握手时保持 valid 和数据。只在已完成上一个字后留空拍。
            in_valid = reset_n && sent < 8 && !(scenario == 1 && gap);
            in_data = scenario == 1 ? 8'h40 + (sent >> 1) :
                      scenario == 3 && cycle >= 5 ? 8'h80 + sent : 8'h40 + sent;
            @(negedge clk);
        end
        $finish;
    end
endmodule
